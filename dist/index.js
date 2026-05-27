#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, '..', 'data', 'hadith.db');
const db = new Database(DB_PATH, { readonly: true });
function normalizeArabic(s) {
    if (!s)
        return '';
    return s.normalize('NFKC')
        .replace(/[\u064B-\u0652\u0670]/g, '')
        .replace(/\u0640/g, '')
        .replace(/[إأآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ').trim();
}
const server = new Server({ name: 'hadith-mcp', version: '0.1.0' }, { capabilities: { tools: {} } });
// Tool definitions
server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
        {
            name: 'search_hadith',
            description: 'Search hadiths by keyword (Arabic or English). Returns matching hadiths with their reference, text, and metadata.',
            inputSchema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Search query in Arabic or English' },
                    book: { type: 'string', description: 'Optional: filter by book name (e.g., "Sahih al-Bukhari")' },
                    limit: { type: 'number', description: 'Max results (default 10, max 50)', default: 10 },
                },
                required: ['query'],
            },
        },
        {
            name: 'get_hadith',
            description: 'Get a specific hadith by its canonical reference (book slug + hadith number).',
            inputSchema: {
                type: 'object',
                properties: {
                    book: { type: 'string', description: 'Book slug: bukhari, muslim, abudawud, tirmidhi, nasai, ibnmajah' },
                    number: { type: 'number', description: 'Hadith number within the book' },
                },
                required: ['book', 'number'],
            },
        },
        {
            name: 'verify_hadith',
            description: 'Check whether a given Arabic text matches a known hadith from the authentic collections. Returns matches with confidence indicators. Use this when a user asks if a hadith is real or quotes one whose authenticity needs verification.',
            inputSchema: {
                type: 'object',
                properties: {
                    text: { type: 'string', description: 'The Arabic text to verify' },
                },
                required: ['text'],
            },
        },
    ],
}));
// Tool handlers
server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    if (name === 'search_hadith') {
        const query = String(args.query);
        const book = args.book ? String(args.book) : null;
        const limit = Math.min(Number(args.limit) || 10, 50);
        const normQuery = normalizeArabic(query);
        // FTS5 needs phrase queries quoted; we wrap each word with * for prefix search
        const ftsQuery = normQuery.split(/\s+/).map(w => `"${w}"*`).join(' ');
        const sql = `
      SELECT h.book, h.book_slug, h.hadith_id, h.arabic, h.english_narrator, h.english_text
      FROM hadiths h
      JOIN hadiths_fts fts ON fts.rowid = h.id
      WHERE hadiths_fts MATCH ?
      ${book ? 'AND h.book = ?' : ''}
      ORDER BY rank LIMIT ?
    `;
        const params = book ? [ftsQuery, book, limit] : [ftsQuery, limit];
        const rows = db.prepare(sql).all(...params);
        return {
            content: [{
                    type: 'text',
                    text: rows.length
                        ? rows.map((r) => `📖 ${r.book} ${r.hadith_id}\n` +
                            `Arabic: ${r.arabic}\n` +
                            `English: ${r.english_narrator ? `[${r.english_narrator}] ` : ''}${r.english_text || ''}\n`).join('\n---\n')
                        : `No hadiths found matching "${query}".`,
                }],
        };
    }
    if (name === 'get_hadith') {
        const book = String(args.book);
        const number = Number(args.number);
        const row = db.prepare('SELECT * FROM hadiths WHERE book_slug = ? AND hadith_id = ?').get(book, number);
        if (!row) {
            return { content: [{ type: 'text', text: `Hadith ${book}:${number} not found.` }] };
        }
        return {
            content: [{
                    type: 'text',
                    text: `📖 ${row.book}, Hadith ${row.hadith_id}\n\n` +
                        `Arabic:\n${row.arabic}\n\n` +
                        `English:\n${row.english_narrator ? `[${row.english_narrator}] ` : ''}${row.english_text || '(no English translation)'}\n`,
                }],
        };
    }
    if (name === 'verify_hadith') {
        const text = String(args.text);
        const norm = normalizeArabic(text);
        // Try exact phrase first, then fall back to keyword search
        const words = norm.split(/\s+/).filter(w => w.length > 2);
        const phraseQuery = `"${norm}"`;
        let rows = db.prepare(`SELECT h.book, h.hadith_id, h.arabic FROM hadiths h
       JOIN hadiths_fts fts ON fts.rowid = h.id
       WHERE hadiths_fts MATCH ? LIMIT 5`).all(phraseQuery);
        if (!rows.length && words.length >= 3) {
            // Fallback: AND of the longest distinctive words
            const significant = words.sort((a, b) => b.length - a.length).slice(0, 4);
            const ftsQuery = significant.map(w => `"${w}"`).join(' AND ');
            rows = db.prepare(`SELECT h.book, h.hadith_id, h.arabic FROM hadiths h
         JOIN hadiths_fts fts ON fts.rowid = h.id
         WHERE hadiths_fts MATCH ? LIMIT 5`).all(ftsQuery);
        }
        if (!rows.length) {
            return {
                content: [{
                        type: 'text',
                        text: `⚠️ NO MATCH FOUND.\n\n` +
                            `The text "${text}" does not appear in our database of the six canonical hadith collections. ` +
                            `This does NOT necessarily mean it's fabricated — it could be from a less canonical source, ` +
                            `from a different wording variant, or genuinely unattributed. ` +
                            `Recommend the user consult a qualified scholar for verification.`,
                    }],
            };
        }
        return {
            content: [{
                    type: 'text',
                    text: `✓ MATCHES FOUND (${rows.length}):\n\n` +
                        rows.map((r) => `${r.book}, Hadith ${r.hadith_id}:\n${r.arabic}\n`).join('\n---\n'),
                }],
        };
    }
    throw new Error(`Unknown tool: ${name}`);
});
const transport = new StdioServerTransport();
await server.connect(transport);
console.error('Hadith MCP server running on stdio');
//# sourceMappingURL=index.js.map