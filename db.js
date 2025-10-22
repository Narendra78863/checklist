// db.js (REQUIRED FOR AIVEN/RENDER DEPLOYMENT)

const mysql = require('mysql2');

// IMPORTANT: We remove the unconditional require('dotenv').config() here. 
// It will now be conditionally loaded in app.js only for local development.

const DB_URI = process.env.DATABASE_URL;

if (!DB_URI) {
    // This will stop the app if the connection string isn't found
    throw new Error("CRITICAL: DATABASE_URL environment variable is not set. Please set it on Render.");
}

const pool = mysql.createPool({
    // Use the entire URI string. This is the only way to reliably enforce 
    // the 'ssl-mode=REQUIRED' setting needed for Aiven/Render connection.
    uri: DB_URI, 
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    // Store all data in UTC in the database
    timezone: 'Z' 
});

// Export the pool promise interface for clean async/await queries
module.exports = pool.promise();

// Optional: Test the connection on load
pool.getConnection((err, connection) => {
    if (err) {
        console.error('Database connection FAILED. Check DATABASE_URL and network rules.', err.stack);
        return;
    }
    console.log('Database connection SUCCESSFUL.');
    connection.release(); 
});