import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
const DB_PATH = './data/hadith.db';
const DATA_DIR = './data/hadith-json/db/by_book/the_9_books';
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
// Schema
db.exec(`
  CREATE TABLE IF NOT EXISTS hadiths (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book TEXT NOT NULL,
    book_slug TEXT NOT NULL,
    hadith_id INTEGER NOT NULL,
    chapter_id INTEGER,
    arabic TEXT NOT NULL,
    arabic_normalized TEXT NOT NULL,
    english_narrator TEXT,
    english_text TEXT,
    UNIQUE(book_slug, hadith_id)
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS hadiths_fts USING fts5(
    arabic_normalized, english_text,
    content='hadiths', content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
  );

  CREATE TRIGGER IF NOT EXISTS hadiths_ai AFTER INSERT ON hadiths BEGIN
    INSERT INTO hadiths_fts(rowid, arabic_normalized, english_text)
    VALUES (new.id, new.arabic_normalized, new.english_text);
  END;
`);
// Arabic normalization (your BO experience pays off here)
function normalizeArabic(s) {
    if (!s)
        return '';
    return s
        .normalize('NFKC')
        .replace(/[\u064B-\u0652\u0670]/g, '') // strip tashkeel
        .replace(/\u0640/g, '') // strip tatweel
        .replace(/[إأآٱ]/g, 'ا') // unify alif
        .replace(/ى/g, 'ي') // unify ya
        .replace(/ة/g, 'ه') // unify ta marbuta
        .replace(/\s+/g, ' ')
        .trim();
}
const insert = db.prepare(`
  INSERT OR REPLACE INTO hadiths
  (book, book_slug, hadith_id, chapter_id, arabic, arabic_normalized, english_narrator, english_text)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const books = [
    { slug: 'bukhari', name: 'Sahih al-Bukhari' },
    { slug: 'muslim', name: 'Sahih Muslim' },
    { slug: 'abudawud', name: 'Sunan Abi Dawud' },
    { slug: 'tirmidhi', name: 'Jami at-Tirmidhi' },
    { slug: 'nasai', name: 'Sunan an-Nasai' },
    { slug: 'ibnmajah', name: 'Sunan Ibn Majah' },
    // skip muwatta, ahmad, darimi for v0 — focus on the 6 canonical
];
const insertMany = db.transaction((rows, book) => {
    for (const h of rows) {
        insert.run(book.name, book.slug, h.id, h.idInBook ?? h.id, h.chapterId ?? null, h.arabic, normalizeArabic(h.arabic), h.english?.narrator ?? null, h.english?.text ?? null);
    }
});
for (const book of books) {
    const filePath = join(DATA_DIR, `${book.slug}.json`);
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    // Inspect the actual shape first — the JSON may wrap hadiths differently
    const hadiths = Array.isArray(data) ? data : data.hadiths;
    console.log(`Ingesting ${book.name}: ${hadiths.length} hadiths`);
    insertMany(hadiths, book);
}
console.log('Done.');
const result = db.prepare('SELECT COUNT(*) as n FROM hadiths').get();
console.log(`Total: ${result.n} hadiths`);
db.close();
//# sourceMappingURL=ingest.js.map