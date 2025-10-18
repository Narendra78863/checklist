// db.js

const mysql = require('mysql2');
// Load environment variables from .env file
require('dotenv').config(); 

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    // FIX: Remove explicit timezone setting. We will handle IST formatting 
    // explicitly in app.js and submit the IST string directly to the DB.
    // timezone: 'Z' or null is often safer here.
    timezone: 'Z' 
});

// Export the pool promise interface for clean async/await queries
module.exports = pool.promise();

// Optional: Test the connection on load
pool.getConnection((err, connection) => {
    if (err) {
        console.error('Database connection FAILED: Please ensure MySQL is running and credentials are correct.', err.stack);
        return;
    }
    console.log('Database connection SUCCESSFUL.');
    connection.release(); 
});