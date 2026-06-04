import { Client, GatewayIntentBits, AttachmentBuilder } from 'discord.js';
import { GoogleGenAI } from '@google/genai';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import fs from 'fs';
import path from 'path';
import https from 'https';
import dotenv from 'dotenv';
dotenv.config({ path: path.resolve(process.cwd(), '.env') });


// CONFIGURATION & INITIALIZATION
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});


// Initialize the Gemini SDK
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const PREFIX = '!';

let db;
(async () => {
    // Open/Create SQLite database
    db = await open({
        filename: './research_assistant.db',
        driver: sqlite3.Database
    });
    
    await db.exec(`
        CREATE TABLE IF NOT EXISTS progress (
            user_id TEXT,
            paper_title TEXT,
            status TEXT,
            PRIMARY KEY (user_id, paper_title)
        )
    `);
})();


// HELPER FUNCTIONS
function downloadFile(url, dest) {
    return new Promise((resolve, reject) => {
        const file = fs.createWriteStream(dest);

        https.get(url, (response) => {
            response.pipe(file);
            file.on('finish', () => {
                file.close(resolve);
            });
        }).on('error', (err) => {
            fs.unlink(dest, () => reject(err));
        });
    });
}


// Safely splits long AI text into Discord's 2000 character limit chunks
async function sendLongMessage(message, text) {
    if (text.length <= 2000) {
        await message.reply(text);
        return;
    }

    const chunks = text.match(/[\s\S]{1,1900}/g) || [];
    for (const chunk of chunks) {
        await message.channel.send(chunk);
    }
}


// BOT LOGIC / COMMAND HANDLER
client.once('clientReady', () => {
    console.log(`Research Assistant Bot is online as ${client.user.tag}`);
});

client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.content.startsWith(PREFIX)) {
        return;
    }

    const args = message.content.slice(PREFIX.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();


    // 0. HELP MENU
    if (command === 'commands' || command === 'help') {
        const helpMenu = 
`### AI Research Assistant — Command Guide
Here are the available utilities you can use for your studies and papers:

**Academic & AI Tools:**
* \`!summarize\` - *Attach a PDF research paper* to get a breakdown of its core objectives, methodology, and key findings.
* \`!notes\` - *Attach a PDF file* to extract main concepts into structured study notes and a custom self-test Q&A.
* \`!explain <concept>\` - Breaks down difficult academic terms with simple college-level explanations and analogies.
* \`!cite <source details>\` - Generates formatted citations in both APA (7th ed.) and MLA (9th ed.) layouts.

**Progress Tracking:**
* \`!track <reading|completed> <Paper Title>\` - Logs or updates your reading progress for a specific paper.
* \`!readinglist\` - Displays your personal dashboard of tracked research papers and progress statuses.
* \`!untrack <Paper Title>\` — Removes a specific paper entirely from your reading list.

*Tip: Make sure to attach your PDFs directly to the message when using \`!summarize\` or \`!notes\`!*`;

        return message.reply(helpMenu);
    }


    // 1. SUMMARIZE PAPER
    if (command === 'summarize') {
        const attachment = message.attachments.first();

        if (!attachment || !attachment.name.endsWith('.pdf')) {
            return message.reply('Please attach a PDF research paper to your message.');
        }

        await message.reply('Downloading and processing the paper... (This may take a moment)');

        const localPath = path.basename(attachment.name);

        try {
            await downloadFile(attachment.url, localPath);

            // Upload file to Gemini's Files API
            const uploadResult = await ai.files.upload({
                file: localPath,
                mimeType: 'application/pdf',
            });

            // replaced the current ai.models.generateContent with this
            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: [
                    {
                        fileData: {
                            mimeType: uploadResult.mimeType,
                            fileUri: uploadResult.uri
                        }
                    },
                    "Provide a comprehensive summary of this research paper. Include the Core Objective, Methodology, Key Findings, and Limitations."
                ],
            });

            // Clean up the files
            await ai.files.delete({ name: uploadResult.name });
            fs.unlinkSync(localPath);

            await sendLongMessage(message, `### Paper Summary:\n${response.text}`);
        } 
        
        catch (error) {
            if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
            console.error(error);
            message.reply('An error occurred while analyzing the document.');
        }
    }


    // 2. CREATE STUDY NOTES
    if (command === 'notes') {
        const attachment = message.attachments.first();
        if (!attachment || !attachment.name.endsWith('.pdf')) {
            return message.reply('Please attach a PDF to generate notes from.');
        }

        await message.reply('Extracting key concepts and formatting study notes...');
        const localPath = `notes_${path.basename(attachment.name)}`;

        try {
            await downloadFile(attachment.url, localPath);

            const uploadResult = await ai.files.upload({
                file: localPath,
                mimeType: 'application/pdf',
            });

            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: [
                    {
                        fileData: {
                            mimeType: uploadResult.mimeType,
                            fileUri: uploadResult.uri
                        }
                    },
                    "Generate structured study notes from this document. Use bullet points, bold key terms, and create a 'Quick Q&A' section at the end for self-testing."
                ],
            });

            // Clean up files safely
            await ai.files.delete({ name: uploadResult.name });
            fs.unlinkSync(localPath);

            await sendLongMessage(message, response.text);
        } 
        
        catch (error) {
            if (fs.existsSync(localPath)) {
                fs.unlinkSync(localPath);
            }
            
            console.error("Gemini Notes Error:", error);
            message.reply('Failed to generate study notes.');
        }
    }


    // 3. EXPLAIN DIFFICULT CONCEPT
    if (command === 'explain') {
        const concept = args.join(' ');

        if (!concept) {
            return message.reply('Please provide a concept. Example: `!explain Quantum Entanglement`');
        }

        await message.reply(`Breaking down: *${concept}*...`);

        try {
            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: [`Explain the academic concept '${concept}' to a college student. Provide a simple analogy and a concrete example.`]
            });

            await sendLongMessage(message, `### Concept Breakdown: ${concept}\n${response.text}`);
        } 
        
        catch (error) {
            console.error("Gemini Explain Error:", error);
            message.reply('Error fetching breakdown from AI.');
        }
    }


    // 4. GENERATE CITATIONS
    if (command === 'cite') {
        const details = args.join(' ');
        if (!details) {
            return message.reply('Please provide source details. Example: `!cite Vaswani 2017 Attention is all you need`');
        }

        try {
            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: [`Based on these details: '${details}', generate a formal academic citation in both APA (7th ed.) and MLA (9th ed.) formats.`]
            });


            await sendLongMessage(message, `### Generated Citations:\n${response.text}`);
        } 
        
        catch (error) {
            console.error("Gemini Cite Error:", error);
            message.reply('Error generating citation.');
        }
    }


    // 5. TRACK READING PROGRESS
    if (command === 'track') {
        const status = args.shift()?.toLowerCase();
        const paperTitle = args.join(' ');

        if (!status || !['reading', 'completed'].includes(status) || !paperTitle) {
            return message.reply('Usage: `!track [reading|completed] [Paper Title]`\n*Example: !track reading Attention Is All You Need*');
        }

        const userId = message.author.id;

        try {
            await db.run(`
                INSERT INTO progress (user_id, paper_title, status)
                VALUES (?, LOWER(?), ?)
                ON CONFLICT(user_id, paper_title) DO UPDATE SET 
                    status = excluded.status
            `, [userId, paperTitle, status]);

            const emoji = status === 'reading' ? '📖' : '✅';
            await message.reply(`${emoji} Updated: *${paperTitle}* is now marked as **${status}**.`);
        } 

        catch (error) {
            console.error(error);
            message.reply('Failed to update progress database.');
        }
    }


    // 5.5 REMOVE PAPER FROM PROGRESS TRACKER
    if (command === 'untrack' || command === 'remove') {
        const paperTitle = args.join(' ');

        if (!paperTitle) {
            return message.reply('Usage: `!untrack [Paper Title]`\n*Example: !untrack Attention Is All You Need*');
        }

        const userId = message.author.id;

        try {
            const result = await db.run(`
                DELETE FROM progress 
                WHERE user_id = ? AND paper_title = LOWER(?)
            `, [userId, paperTitle]);

            // result.changes tells  how many rows were actually deleted
            if (result.changes === 0) {
                await message.reply(`I couldn't find a paper titled *${paperTitle}* on your reading list.`);
            } else {
                await message.reply(`Removed: *${paperTitle}* has been deleted from your reading list.`);
            }
        } 

        catch (error) {
            console.error(error);
            message.reply('⚠️ Failed to remove paper from the database.');
        }
    }


    // 6. VIEW READING LIST
    if (command === 'readinglist') {
        const userId = message.author.id;

        try {
            const rows = await db.all('SELECT paper_title, status FROM progress WHERE user_id = ?', [userId]);

            if (rows.length === 0) {
                return message.reply('Your reading list is currently empty. Use `!track` to add papers!');
            }

            let responseText = `### ${message.author.username}'s Reading List:\n`;
            rows.forEach(row => {
                const emoji = row.status === 'reading' ? '📖' : '✅';
                responseText += `${emoji} *${row.paper_title}* — **${row.status.charAt(0).toUpperCase() + row.status.slice(1)}**\n`;
            });

            await message.reply(responseText);
        } 
        
        catch (error) {
            console.error(error);
            message.reply('Failed to fetch your reading list.');
        }
    }
});

client.login(process.env.DISCORD_TOKEN);
