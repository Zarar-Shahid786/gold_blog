import mysql from "mysql2/promise";
import dotenv from "dotenv";

dotenv.config();

const dbConfig = {
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || ""
};

const dbName = process.env.DB_NAME || "gold_blog_db";

// Connection pool
let pool = null;

export const getPool = () => {
  if (!pool) {
    pool = mysql.createPool({
      ...dbConfig,
      database: dbName,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0
    });
  }
  return pool;
};

// Auto-initialize Database, Table, and Seed Data
export const initDB = async () => {
  try {
    // 1. Ensure database exists
    const rootConn = await mysql.createConnection(dbConfig);
    await rootConn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\`;`);
    await rootConn.end();

    const db = getPool();

    // 2. Ensure table exists
    // Note: 'content' uses LONGTEXT so it supports raw HTML, rich text, or JSON
    const createTableQuery = `
      CREATE TABLE IF NOT EXISTS blogs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        subtitle VARCHAR(255) DEFAULT '',
        readTime VARCHAR(50) DEFAULT '5 min read',
        date VARCHAR(50) DEFAULT '',
        category VARCHAR(100) DEFAULT 'Trending',
        lang VARCHAR(10) NOT NULL DEFAULT 'en',
        tags JSON,
        image LONGTEXT,
        content LONGTEXT,
        createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_blogs_lang (lang)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `;
    await db.query(createTableQuery);

    // Ensure 'lang' column exists on pre-existing tables
    const [langCols] = await db.query("SHOW COLUMNS FROM blogs LIKE 'lang'");
    if (langCols.length === 0) {
      await db.query(
        "ALTER TABLE blogs ADD COLUMN lang VARCHAR(10) NOT NULL DEFAULT 'en' AFTER category, ADD INDEX idx_blogs_lang (lang)"
      );
    }

    // 3. Seed initial blog data if table is empty
    const [rows] = await db.query("SELECT COUNT(*) as count FROM blogs");
    if (rows[0].count === 0) {
      const seedBlog = {
        title: "Khelo Jeeto Gold Hunter: Scan & Win Real Rewards",
        subtitle: "How to play arrow puzzle games, scan to win gold, and earn real cash with zero investment.",
        readTime: "4 min read",
        date: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        category: "Trending",
        lang: "en",
        tags: JSON.stringify(["All", "Trending", "Gold Hunter", "Khelo Jeeto", "Scan & Win"]),
        image: "https://images.unsplash.com/photo-1610375461246-83df859d849d?auto=format&fit=crop&w=1080&q=80",
        content: "<p>Welcome to Gold Hunter — the free Scan &amp; Win and arrow puzzle game app where you collect gold rewards every day with zero investment.</p><h2>Two Ways to Win Gold</h2><p>Use the Scan &amp; Win module on your phone to detect gold and grow your treasure, or clear arrow puzzle levels to collect gold rewards on every stage.</p><h2>Daily Streak and Cash Out</h2><p>Play daily to keep your streak bonus active, follow fair play reward rules, and cash out your gold as real money when you reach the withdrawal threshold.</p>"
      };

      await db.query(
        `INSERT INTO blogs (title, subtitle, readTime, date, category, lang, tags, image, content) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          seedBlog.title,
          seedBlog.subtitle,
          seedBlog.readTime,
          seedBlog.date,
          seedBlog.category,
          seedBlog.lang,
          seedBlog.tags,
          seedBlog.image,
          seedBlog.content
        ]
      );
      console.log("✅ Seed blog post added to MySQL database!");
    }

    console.log("✅ MySQL Database and 'blogs' table are ready!");
  } catch (error) {
    console.error("❌ MySQL initialization error:", error.message);
  }
};

export default { getPool, initDB };
