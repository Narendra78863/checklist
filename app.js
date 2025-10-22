const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
require('dotenv').config();
const bcrypt = require('bcryptjs');
const session = require('express-session');
const moment = require('moment-timezone'); // FIX 1: CRITICAL: Ensure moment-timezone is imported
if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config();
}

const db = require('./db');
const { generateUpcomingTasks } = require('./taskScheduler');

const app = express();
const port = process.env.PORT || 3000;
const frequencyMap = {
    'Daily': 'D',
    'Weekly': 'W',
    'Monthly': 'M',
    'Annually': 'A',
    'Once': 'O', 
    // Add any other frequency selections from your HTML form here
};
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(session({
    secret: process.env.SESSION_SECRET || 'fallback_secret_for_dev_only',
    resave: false,
    saveUninitialized: true,
    cookie: { secure: process.env.NODE_ENV === 'production' }
}));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Configure storage for Multer
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        // Ensure this directory exists!
        cb(null, 'public/uploads/task_photos'); 
    },
    filename: (req, file, cb) => {
        // Create unique file name: taskID-timestamp.ext
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, req.params.taskId + '-' + uniqueSuffix + path.extname(file.originalname));
    }
});

const upload = multer({ storage: storage });

// IMPORTANT: You must also expose the 'public/uploads/task_photos' directory statically
app.use('/uploads/task_photos', express.static(path.join(__dirname, 'public/uploads/task_photos')));

// =========================================================================
// UTILITY FUNCTIONS FOR DATE/TIME CALCULATION
// =========================================================================

/**
 * FIX 2: Uses moment-timezone to ensure the deadline is always calculated
 * relative to the dateString/timeString in IST, preventing date shifts.
 */
const createDeadline = (dateString, timeString) => {
    // Handle hourly tasks which may already have an ISO-like string
    if (String(dateString).includes('T')) {
        // Use moment.tz to parse the ISO string and pin it to IST
        return moment.tz(dateString, 'Asia/Kolkata').toDate();
    }
    
    let dateMoment;
    
    if (timeString) {
        // Parse the YYYY-MM-DD HH:MM string and explicitly define it as IST
        dateMoment = moment.tz(`${dateString} ${timeString}`, 'YYYY-MM-DD HH:mm', 'Asia/Kolkata');
    } else {
        // If no time, default to noon (12:00:00) IST
        dateMoment = moment.tz(`${dateString} 12:00`, 'YYYY-MM-DD HH:mm', 'Asia/Kolkata');
    }
    
    return dateMoment.toDate(); // Return a native Date object for delay comparison
};


/**
 * Calculates the delay in days between the deadline and the comparison date.
 */
const calculateDelay = (deadlineDate, comparisonDate) => {
    if (comparisonDate.getTime() > deadlineDate.getTime()) {
        const diffMs = comparisonDate.getTime() - deadlineDate.getTime();
        return (diffMs / (1000 * 60 * 60 * 24)).toFixed(2); 
    }
    return '0.00';
};

/**
 * Formats a Date object or string into IST (DD/MM/YYYY HH:MM).
 */
const formatDateIST = (dateInput) => {
    if (!dateInput) return 'N/A';
    
    // Treat the input as UTC time (default MySQL interpretation) and convert to IST
    // Note: If dateInput is a date-only string ('YYYY-MM-DD'), moment.utc() will treat it as UTC midnight,
    // which is what we need to convert correctly to an IST display date.
    const m = moment.utc(dateInput).tz('Asia/Kolkata');
    
    if (!m.isValid()) return 'Invalid Date';

    return m.format('DD/MM/YYYY HH:mm');
};

// =========================================================================


// GET / - Login/Registration page
app.get('/', async (req, res) => {
    let db_status = 'Connecting...';
    try {
        await db.query('SELECT 1');
        db_status = 'Connected!';
    } catch (error) {
        console.error('Error connecting to MySQL:', error.message);
        db_status = 'Failed: ' + (error.code || error.message);
    }

    res.render('login', { db_status, message: req.query.message || null });
});

// POST /register
app.post('/register', async (req, res) => {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
        return res.render('login', { db_status: 'Connected!', message: 'All fields are required for registration.' });
    }

    try {
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        await db.query(
            'INSERT INTO users (name, email, password) VALUES (?, ?, ?)',
            [name, email, hashedPassword]
        );

        res.render('login', {
            db_status: 'Connected!',
            message: 'User ' + name + ' registered successfully! You can now log in.'
        });

    } catch (error) {
        let message = 'Registration failed due to a server error.';
        if (error.code === 'ER_DUP_ENTRY') {
            message = 'Registration failed. This email is already in use.';
        } else {
            console.error('Registration Error:', error);
        }
        res.render('login', {
            db_status: 'Connected!',
            message: message
        });
    }
});


// POST /login
app.post('/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.render('login', { db_status: 'Connected!', message: 'Please enter both email and password to log in.' });
    }

    try {
        const [users] = await db.query('SELECT id, name, password, role FROM users WHERE email = ?', [email]); 
        const user = users[0];

        if (!user) {
            return res.render('login', {
                db_status: 'Connected!',
                message: 'Login failed. Invalid email or password.'
            });
        }

        const isMatch = await bcrypt.compare(password, user.password);

        if (isMatch) {
            req.session.userId = user.id;
            req.session.userName = user.name;
            req.session.userRole = user.role;

            if (user.role === 'Admin') {
                return res.redirect('/admin/dashboard'); 
            } else {
                return res.redirect('/dashboard');
            }

        } else {
            return res.render('login', {
                db_status: 'Connected!',
                message: 'Login failed. Invalid email or password.'
            });
        }

    } catch (error) {
        console.error('Login Error:', error);
        res.render('login', {
            db_status: 'Connected!',
            message: 'Login failed due to a server error.'
        });
    }
});

// Middleware to protect routes (checks if user is logged in AND is a Doer)
const requireDoerLogin = (req, res, next) => {
    if (!req.session.userId || req.session.userRole !== 'Doer') {
        return res.redirect('/');
    }
    next();
};

// Middleware for Admin (checks if user is logged in AND is an Admin)
const requireAdminLogin = (req, res, next) => {
    if (!req.session.userId || req.session.userRole !== 'Admin') {
        return res.redirect('/');
    }
    next();
};


// app.js - GET /dashboard (Doer Portal)
app.get('/dashboard', requireDoerLogin, async (req, res) => {
    try {
        const userId = req.session.userId;
        const userName = req.session.userName;
        // FIX 1: Retrieve userRole from session (assuming it was set during login)
        const userRole = req.session.userRole || 'Doer'; 
        
        // FIX 3: Use moment to get the current time in IST for accurate delay calculation
        const now = moment().tz('Asia/Kolkata').toDate(); 
        
        // Setup dates based on IST (today for filtering start)
        const today = moment().tz('Asia/Kolkata').startOf('day').toDate();
        const yesterday = moment(today).subtract(1, 'days').toDate();
        
        // 1. Get Date Range Parameters
        let { startDate, endDate } = req.query;
        
        // Define default date range (next 5 days from today)
        if (!startDate || !endDate) {
            startDate = moment(today).format('YYYY-MM-DD');
            const defaultEndDate = moment(today).add(4, 'days'); // Today + 4 days = 5 days total
            endDate = defaultEndDate.format('YYYY-MM-DD');
        }
        
        // FIX 4: Initialize filter dates using moment.tz to pin them to IST midnight
        const startFilterDate = moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').toDate();
        let endFilterDate = moment.tz(endDate, 'YYYY-MM-DD', 'Asia/Kolkata').toDate();
        // Ensure end date filter includes the entire day (move to midnight of the *next* day)
        endFilterDate = moment(endFilterDate).add(1, 'days').toDate(); 

        // 2. Fetch ALL relevant base tasks
        const [baseTasks] = await db.query('SELECT * FROM tasks WHERE doer_id = ? ORDER BY start_date ASC', [userId]);
        const baseTaskIds = baseTasks.map(t => t.id);
        
        // 3. Fetch all completed instance data (INCLUDING photo_url)
        let completedInstancesMap = {};

        if (baseTaskIds.length > 0) {
            const [completedRows] = await db.query(
                // FIX 2: Fetch the photo_url along with the date and completion timestamp
                `SELECT base_task_id, DATE_FORMAT(completed_date, '%Y-%m-%d') as completed_date_str, 
                        photo_url, completion_timestamp 
                 FROM completed_instances WHERE base_task_id IN (?)`,
                [baseTaskIds]
            );

            completedRows.forEach(row => {
                const id = row.base_task_id;
                const dateStr = row.completed_date_str;
                
                if (!completedInstancesMap[id]) {
                    completedInstancesMap[id] = {};
                }
                // Store the entire instance data keyed by the planned date string
                completedInstancesMap[id][dateStr] = {
                    photo_url: row.photo_url,
                    completion_timestamp: row.completion_timestamp // Needed for accurate delay calculation
                };
            });
        }
        
        let allGeneratedTasks = [];

        // 4. Generate instances (Generate for a wide period to cover the max possible date range)
        const maxDaysToGenerate = Math.ceil((endFilterDate.getTime() - yesterday.getTime()) / (1000 * 60 * 60 * 24)) + 1;
        
        baseTasks.forEach(task => {
            const generated = generateUpcomingTasks(task, yesterday, maxDaysToGenerate);
            
            generated.forEach(instance => {
                const dateKey = String(instance.planned_date_display).split('T')[0];
                const completedData = completedInstancesMap[task.id] ? completedInstancesMap[task.id][dateKey] : null;
                const isCompleted = !!completedData; // True if completedData exists

                instance.status = isCompleted ? 'completed' : 'pending';
                // Add completion details for use in Step 6
                if (isCompleted) {
                    instance.photo_url = completedData.photo_url;
                    instance.completion_timestamp = completedData.completion_timestamp;
                }
                
                allGeneratedTasks.push(instance);
            });
        });

        // 5. Filter for PENDING tasks (for the main dashboard list) and apply Date Range
        let tasksInRange = allGeneratedTasks.filter(task => {
            // Only show PENDING tasks on the doer's main dashboard
            if (task.status === 'completed') return false; 
            
            // FIX 5: Use moment.tz to correctly parse the date string from generateUpcomingTasks
            let plannedDateStart;
            if (String(task.planned_date_display).includes('T')) {
                // Hourly tasks already have a full timestamp
                plannedDateStart = moment.tz(task.planned_date_display, 'Asia/Kolkata').toDate();
            } else {
                // Daily/Weekly tasks: parse YYYY-MM-DD string as IST midnight
                plannedDateStart = moment.tz(task.planned_date_display, 'YYYY-MM-DD', 'Asia/Kolkata').toDate();
            }

            return plannedDateStart >= startFilterDate && plannedDateStart < endFilterDate;
        });

        // 6. Sort, calculate delay, and finalize the list
        tasksInRange.sort((a, b) => new Date(a.planned_date_display) - new Date(b.planned_date_display));
        
        tasksInRange = tasksInRange.map(task => {
            // --- DELAY CALCULATION LOGIC ---
            let delayDays = '0.00';
            
            if (task.status !== 'completed') {
                // Deadline created using the fixed createDeadline
                const deadlineDate = createDeadline(task.planned_date_display, task.timeline);
                delayDays = calculateDelay(deadlineDate, now);
            }
            // Note: Delay calculation for completed tasks is not needed here 
            // since completed tasks are filtered out of tasksInRange.
            // ------------------------------------
            
            return { ...task, delayDays: delayDays };
        });
        
        // --- Final Count and Display ---
        const totalPendingCount = tasksInRange.length; 
        
        // Render the dashboard
        res.render('dashboard', {
            userName: req.session.userName,
            userRole: userRole, // <-- FIX 1: Passing the required userRole
            tasks: tasksInRange, 
            pendingCount: totalPendingCount,
            startDate: startDate, 
            endDate: req.query.endDate ? req.query.endDate : endDate,
            formatDateLocal: formatDateIST // Ensure this helper is passed if needed in EJS
        });

    } catch (error) {
        console.error('Doer Dashboard Load Error:', error);
        res.send('<h1>Error loading Doer dashboard.</h1><p>Please check the server console for details.</p>');
    }
});
// app.js - GET /admin/dashboard
app.get('/admin/dashboard', requireAdminLogin, async (req, res) => {
    try {
        const now = new Date(); 
        const today = new Date();
        today.setHours(0, 0, 0, 0); 
        const yesterday = new Date(today);
        yesterday.setDate(today.getDate() - 1); 
        
        // Fetch ALL users who are 'Doer'
        const [users] = await db.query("SELECT id, name FROM users WHERE role = 'Doer' ORDER BY name ASC"); 
        
        // Fetch ALL base tasks with the doer's name
const [baseTasks] = await db.query(`SELECT t.*, u.name AS doerName FROM tasks t JOIN users u ON t.doer_id = u.id ORDER BY t.id DESC`);

        // --- Section B: Calculate Global Pending Count (No changes needed here for date logic) ---
        const baseTaskIds = baseTasks.map(t => t.id);
        let completedInstancesMap = {};
        let totalPendingCount = 0;

        if (baseTaskIds.length > 0) {
            const [completedRows] = await db.query(
                `SELECT base_task_id, DATE_FORMAT(completed_date, '%Y-%m-%d') as completed_date_str FROM completed_instances WHERE base_task_id IN (?)`,
                [baseTaskIds]
            );

            completedRows.forEach(row => {
                const id = row.base_task_id;
                if (!completedInstancesMap[id]) {
                    completedInstancesMap[id] = new Set();
                }
                completedInstancesMap[id].add(row.completed_date_str);
            });
            
            baseTasks.forEach(task => {
                const generated = generateUpcomingTasks(task, yesterday, 30); 
                
                generated.forEach(instance => {
                    const dateKey = String(instance.planned_date_display).split('T')[0];
                    const isCompleted = completedInstancesMap[task.id] && completedInstancesMap[task.id].has(dateKey);

                    if (!isCompleted) {
                        totalPendingCount++;
                    }
                });
            });
        }
        
        // --- Section C: Render the dashboard ---
        res.render('admin_dashboard', {
            userName: req.session.userName,
            userRole: req.session.userRole,
            users: users, 
            baseTasks: baseTasks, 
            pendingCount: totalPendingCount,
            message: req.query.message || null 
        });

    } catch (error) {
        console.error('Admin Dashboard Load Error:', error);
        res.send('<h1>Error loading Admin dashboard.</h1><p>Please check the server console for details.</p>');
    }
});

// app.js - POST /admin/delete-task
app.post('/admin/delete-task', requireAdminLogin, async (req, res) => {
    const { taskId } = req.body;

    if (!taskId) {
        return res.redirect('/admin/dashboard?message=Error: Missing Task ID.');
    }

    try {
        await db.query('DELETE FROM completed_instances WHERE base_task_id = ?', [taskId]);
        await db.query('DELETE FROM tasks WHERE id = ?', [taskId]);

        res.redirect('/admin/dashboard?message=Success: Recurring task and all its completed records were permanently deleted.');

    } catch (error) {
        console.error('Task Deletion Error:', error);
        res.redirect('/admin/dashboard?message=Error: Failed to delete the task due to a server error.');
    }
});

// app.js - GET /admin/edit-task/:id 
app.get('/admin/edit-task/:id', requireAdminLogin, async (req, res) => {
    const taskId = req.params.id;

    try {
        const [taskResults] = await db.query('SELECT * FROM tasks WHERE id = ?', [taskId]);
        const task = taskResults[0];

        if (!task) {
            return res.redirect('/admin/dashboard?message=Error: Task not found for editing.');
        }

        const [users] = await db.query("SELECT id, name FROM users WHERE role = 'Doer' ORDER BY name ASC"); 

        res.render('admin_edit_task', {
            userName: req.session.userName,
            task: task,
            users: users,
            message: null
        });

    } catch (error) {
        console.error('Admin Edit Task Load Error:', error);
        res.redirect('/admin/dashboard?message=Error: Failed to load edit form due to a server error.');
    }
});

// app.js - GET /admin/report route (REPLACE YOUR ENTIRE EXISTING FUNCTION)
app.get('/admin/report', requireAdminLogin, async (req, res) => {
    try {
        const now = moment().tz('Asia/Kolkata').toDate(); 
        const today = moment().tz('Asia/Kolkata').startOf('day').toDate();
        const yesterday = moment(today).subtract(1, 'days').toDate();

        // 1. Get Date Range and NEW Doer Filter Parameters
        let { startDate, endDate, doerId } = req.query; // Added doerId

        if (!startDate) {
            startDate = moment(today).subtract(7, 'days').format('YYYY-MM-DD');
        }
        if (!endDate) {
            endDate = moment(today).format('YYYY-MM-DD');
        }
        
        // Ensure doerId is treated as a number or null if "All Doers" is selected
        const selectedDoerId = doerId ? parseInt(doerId) : null; 
        
        const startFilterDate = moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').toDate();
        let endFilterDate = moment.tz(endDate, 'YYYY-MM-DD', 'Asia/Kolkata').toDate();
        endFilterDate = moment(endFilterDate).add(1, 'days').toDate(); 

        // --- NEW: Fetch all Doers for the filter dropdown ---
        const [doers] = await db.query("SELECT id, name FROM users WHERE role = 'Doer' ORDER BY name ASC");
        let selectedDoerName = 'All Doers';
        if (selectedDoerId) {
            const doer = doers.find(d => d.id === selectedDoerId);
            if (doer) {
                selectedDoerName = doer.name;
            }
        }
        // ----------------------------------------------------

        // 2. Fetch ALL base tasks with Doer Name (MODIFIED QUERY)
        let taskQuery = `SELECT t.id, t.workstation, t.task_description, t.frequency, t.start_date, t.timeline, u.name AS doerName 
                         FROM tasks t 
                         JOIN users u ON t.doer_id = u.id`;
        const queryParams = [];

        if (selectedDoerId) {
            taskQuery += ` WHERE t.doer_id = ?`;
            queryParams.push(selectedDoerId);
        }
        taskQuery += ` ORDER BY t.id`;

        const [baseTasks] = await db.query(taskQuery, queryParams);
        
        const baseTaskIds = baseTasks.map(t => t.id);
        let completedInstancesMap = {};
        let completedInstancesDataMap = {};

        // 3. Fetch ALL completed instance data
        if (baseTaskIds.length > 0) {
            const [completedRows] = await db.query(
                `SELECT base_task_id, DATE_FORMAT(completed_date, '%Y-%m-%d') as completed_date_key, completion_timestamp, completed_by, photo_url FROM completed_instances WHERE base_task_id IN (?)`,
                [baseTaskIds]
            );

            completedRows.forEach(row => {
                const id = row.base_task_id;
                if (!completedInstancesMap[id]) {
                    completedInstancesMap[id] = new Set();
                    completedInstancesDataMap[id] = new Map(); 
                }
                completedInstancesMap[id].add(row.completed_date_key);
                completedInstancesDataMap[id].set(row.completed_date_key, {
                    timestamp: row.completion_timestamp,
                    photo_url: row.photo_url
                });
            });
        }

        let reportData = [];
        let pendingCount = 0;
        let completedCount = 0;
        let totalCount = 0; 
        let onTimeCount = 0; 
        
        // 4. Generate, filter, and aggregate instances (Logic remains the same, but operates on the filtered baseTasks)
        baseTasks.forEach(task => {
            const maxDaysToGenerate = Math.ceil((endFilterDate.getTime() - yesterday.getTime()) / (1000 * 60 * 60 * 24)) + 1;
            const generated = generateUpcomingTasks(task, yesterday, maxDaysToGenerate);
            
            generated.forEach(instance => {
                
                let plannedDate;
                if (String(instance.planned_date_display).includes('T')) {
                    plannedDate = moment.tz(instance.planned_date_display, 'Asia/Kolkata').toDate();
                } else {
                    plannedDate = moment.tz(instance.planned_date_display, 'YYYY-MM-DD', 'Asia/Kolkata').toDate();
                }

                if (plannedDate >= startFilterDate && plannedDate < endFilterDate) {
                    totalCount++;
                    const dateKey = String(instance.planned_date_display).split('T')[0];
                    const isCompleted = completedInstancesMap[task.id] && completedInstancesMap[task.id].has(dateKey);
                    
                    instance.status = isCompleted ? 'Completed' : 'Pending';
                    
                    let delayDays = '0.00';
                    const deadlineDate = createDeadline(instance.planned_date_display, task.timeline); 
                    let completionDateDisplay = 'N/A';
                    let rawCompletionDateDisplay = 'N/A';
                    let instancePhotoUrl = null; 

                    if (isCompleted) {
                        completedCount++;
                        
                        const completedData = completedInstancesDataMap[task.id].get(dateKey);
                        const completedTime = completedData.timestamp;
                        instancePhotoUrl = completedData.photo_url; 

                        const completionMomentIST = moment.tz(completedTime, 'Asia/Kolkata');
                        
                        // User's required 5h 30m subtraction re-integrated
                        const rawCompletionMoment = completionMomentIST.clone().subtract(5, 'hours').subtract(30, 'minutes');
                        const rawCompletionDateObject = rawCompletionMoment.toDate(); 
                        
                        // Check for ON-TIME completion (Raw Completion < Planned Deadline)
                        if (rawCompletionDateObject.getTime() < deadlineDate.getTime()) {
                            onTimeCount++; 
                            instance.is_on_time = true;
                        } else {
                            instance.is_on_time = false;
                        }

                        // --- DELAY CALCULATION (COMPLETED) ---
                        if (rawCompletionDateObject.getTime() > deadlineDate.getTime()) {
                            const diffMs = rawCompletionDateObject.getTime() - deadlineDate.getTime();
                            delayDays = (diffMs / (1000 * 60 * 60 * 24)).toFixed(2); 
                        } else {
                            delayDays = '0.00'; 
                        }
                        
                        completionDateDisplay = formatDateIST(completedTime); 
                        rawCompletionDateDisplay = formatDateIST(rawCompletionDateObject); 

                    } else {    
                        pendingCount++;
                        // --- PENDING DELAY CALCULATION ---
                        if (now.getTime() > deadlineDate.getTime()) {
                            const diffMs = now.getTime() - deadlineDate.getTime();
                            delayDays = (diffMs / (1000 * 60 * 60 * 24)).toFixed(2); 
                        }
                    }
                    
                    reportData.push({
                        ...instance,
                        doerName: task.doerName,
                        delayDays: delayDays,
                        completionDate: completionDateDisplay,
                        rawCompletionDate: rawCompletionDateDisplay,
                        photo_url: instancePhotoUrl,
                        deadlineDisplay: formatDateIST(deadlineDate) 
                    });
                }
            });
        });
        
        reportData.sort((a, b) => new Date(a.planned_date_display) - new Date(b.planned_date_display));


        // 5. Calculate Final KPIs
        // KPI 1: % Work Not Done = Round((Total Tasks Scheduled / Completed Tasks * 100) - 100, 2)
        const percentWorkNotDone = (completedCount > 0 && totalCount > 0) 
            ? ((completedCount / totalCount * 100) - 100).toFixed(2)
            : (completedCount > 0 ? '100.00' : '0.00'); // If planned > 0 but completed = 0, it's 100% not done.

        // KPI 2: % Work Not Done on Time = Round((Completed Tasks / On Time Tasks * 100) - 100, 2)
        const percentNotOnTime = (onTimeCount > 0 && completedCount > 0)
            ? ((onTimeCount / completedCount * 100) - 100).toFixed(2)
            : (onTimeCount > 0 ? '100.00' : '0.00'); // If completed > 0 but onTime = 0, it's 100% not on time.
        
        
        // 6. Render the Report
        res.render('admin_report', {
            userName: req.session.userName,
            reportData: reportData,
            totalCount: totalCount,
            pendingCount: pendingCount,
            completedCount: completedCount,
            onTimeCount: onTimeCount, 
            percentWorkNotDone: percentWorkNotDone, 
            percentNotOnTime: percentNotOnTime, 
            startDate: startDate,
            endDate: req.query.endDate ? req.query.endDate : endDate,
            formatDateLocal: formatDateIST,
            
            // --- NEW DATA FOR FILTERING ---
            doers: doers, // List of all doers
            selectedDoerId: selectedDoerId, // Currently selected ID
            selectedDoerName: selectedDoerName // Name of the selected doer
        });

    } catch (error) {
        console.error('Admin Report Load Error:', error);
        res.send('<h1>Error loading Admin report.</h1><p>Please check the server console for details.</p>');
    }
});

// POST /admin/assign-task
app.post('/admin/assign-task', requireAdminLogin, async (req, res) => {
    let { doer_id, workstation, start_date, task_description, frequency, timeline } = req.body;
    const assigned_by = req.session.userName;
    
    // FIX 1: Default timeline if it is missing or empty
    timeline = timeline || '00:00';
    
    // FIX 2: Convert frequency word to code (Fixes ER_DATA_TOO_LONG 1406)
    if (frequencyMap[frequency]) {
        frequency = frequencyMap[frequency];
    }
    
    if (!doer_id || !workstation || !start_date || !task_description || !frequency) {
        return res.redirect('/admin/dashboard?message=Error: All required fields are missing to assign a task.');
    }

    try {
        const query = `
            INSERT INTO tasks 
            (doer_id, workstation, start_date, task_description, frequency, planned_date, assigned_by, timeline) 
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `;
        
        // FIX 3: Trim the query string to eliminate invisible characters (Fixes ER_PARSE_ERROR 1064)
        const cleanQuery = query.trim();
        
        await db.query(cleanQuery, [
            doer_id,
            workstation,
            start_date,
            task_description,
            frequency,
            start_date, // planned_date
            assigned_by,
            timeline
        ]);

        res.redirect('/admin/dashboard?message=Success: Task assigned successfully!');

    } catch (error) {
        console.error('Task Assignment Error:', error);
        res.redirect('/admin/dashboard?message=Error: Task assignment failed due to a database issue.');
    }
});// POST /complete-task (Doer Portal) - Mark a task as complete
app.post('/complete-task', requireDoerLogin, async (req, res) => {
    const { baseTaskId, instanceDate } = req.body;
    const userId = req.session.userId; // Get the ID of the user completing the task
    
    if (!baseTaskId || !instanceDate) {
        return res.redirect('/dashboard?error=Missing task data for completion.');
    }

    try {
        // --- FIX START ---
        // 1. The completed_date column (DATE type) should only accept YYYY-MM-DD.
        //    instanceDate (the planned date) is already in YYYY-MM-DD format if it's a daily/weekly task.
        //    We keep instanceDate for the completed_date column as it uniquely identifies the *instance*.
        const completedDateKey = String(instanceDate).split('T')[0]; // Ensure it is just YYYY-MM-DD

        // 2. The completion_timestamp (DATETIME type) must be the exact completion time.
        //    We use moment.tz to get the current time, convert it to an ISO string, and format it for MySQL's DATETIME/TIMESTAMP type.
        //    This is a safe way to ensure the current time is captured and formatted correctly for the column.
        const nowIST = moment().tz('Asia/Kolkata');
        const completionTimestamp = nowIST.format('YYYY-MM-DD HH:mm:ss.SSS'); // Format for DATETIME/TIMESTAMP
        // --- FIX END ---
        
        const query = `INSERT INTO completed_instances (base_task_id, completed_date, completion_timestamp, completed_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE completion_timestamp = VALUES(completion_timestamp), completed_by = VALUES(completed_by)`;
        
        await db.query(query, [
            baseTaskId, 
            completedDateKey, // Use the cleaned YYYY-MM-DD string
            completionTimestamp, // Use the formatted YYYY-MM-DD HH:mm:ss.SSS string
            userId      // Record the user ID for auditing
        ]);

        res.redirect('/dashboard?message=Task marked as completed!');

    } catch (error) {
        console.error('Task Completion Error:', error);
        res.redirect('/dashboard?error=Completion failed. Check server logs.');
    }
});

// POST /admin/edit-task/:id (Admin Portal) - Handle Task Update
app.post('/admin/edit-task/:id', requireAdminLogin, async (req, res) => {
    const taskId = req.params.id;
    let { doer_id, workstation, start_date, task_description, frequency, timeline } = req.body;
    const updated_by = req.session.userName;

    // Default timeline if missing
    timeline = timeline || '00:00'; 
    
    // CRITICAL FIX: Convert frequency word to code (Fixes ER_DATA_TOO_LONG 1406)
    if (frequencyMap[frequency]) {
        frequency = frequencyMap[frequency];
    }

    if (!doer_id || !workstation || !start_date || !task_description || !frequency) {
        return res.redirect(`/admin/edit-task/${taskId}?message=Error: All fields are required.`);
    }

    try {
        const query = `
            UPDATE tasks
            SET doer_id = ?, workstation = ?, start_date = ?, task_description = ?, frequency = ?, updated_by = ?, planned_date = ?, timeline = ?
            WHERE id = ?
        `;
        
        // Trim the query string to eliminate invisible characters (Fixes potential ER_PARSE_ERROR 1064)
        const cleanQuery = query.trim(); 

        await db.query(cleanQuery, [
            doer_id,
            workstation,
            start_date,
            task_description,
            frequency,
            updated_by,
            start_date, // planned_date is reset to start_date upon update
            timeline,
            taskId
        ]);

        res.redirect('/admin/dashboard?message=Success: Task updated successfully! Schedule will restart from the new Start Date.');

    } catch (error) {
        console.error('Task Update Error:', error);
        res.redirect(`/admin/edit-task/${taskId}?message=Error: Task update failed due to a database issue.`);
    }
});

// app.js - POST /doer/task/capture/:taskId/:instanceDate route
app.post('/doer/task/capture/:taskId/:instanceDate', requireDoerLogin, upload.single('taskPhoto'), async (req, res) => {
    const { taskId, instanceDate } = req.params;
    const userId = req.session.userId;
    let photoUrl = null;

    // Check if a file was actually uploaded
    if (req.file) {
        // Construct the public-facing URL path
        photoUrl = '/uploads/task_photos/' + req.file.filename;
    }

    if (!taskId || !instanceDate || !photoUrl) {
        // Handle error if file or task data is missing
        if (req.file) {
            // Delete the file if DB transaction won't happen
            fs.unlink(req.file.path, (err) => {
                if (err) console.error('Failed to delete incomplete upload:', err);
            });
        }
        return res.redirect('/dashboard?error=Missing photo or task data for completion with evidence.');
    }

    try {
        // 1. Prepare the instance key (YYYY-MM-DD)
        const completedDateKey = String(instanceDate).split('T')[0];

        // 2. Prepare the completion timestamp (current time in IST)
        const nowIST = moment().tz('Asia/Kolkata');
        const completionTimestamp = nowIST.format('YYYY-MM-DD HH:mm:ss.SSS');

        // 3. Insert or Update the completed_instances record, now including photo_url
        const query = `
            INSERT INTO completed_instances 
            (base_task_id, completed_date, completion_timestamp, completed_by, photo_url) 
            VALUES (?, ?, ?, ?, ?) 
            ON DUPLICATE KEY UPDATE 
                completion_timestamp = VALUES(completion_timestamp), 
                completed_by = VALUES(completed_by),
                photo_url = VALUES(photo_url)
        `;

        await db.query(query, [
            taskId,
            completedDateKey,
            completionTimestamp,
            userId,
            photoUrl 
        ]);

        res.redirect('/dashboard?message=Task marked as completed with photo evidence!');

    } catch (error) {
        console.error('Task Completion with Photo Error:', error);
        // CRITICAL: Delete the file if the database insert failed
        if (req.file) {
            fs.unlink(req.file.path, (err) => {
                if (err) console.error('Failed to delete file after DB error:', err);
            });
        }
        res.redirect('/dashboard?error=Completion failed due to a server or database error.');
    }
});

// GET /doer/task/capture/:taskId/:instanceDate route (FOR RENDERING THE FORM)
// This is required to show the photo upload form before the POST handler is called.
app.get('/doer/task/capture/:taskId/:instanceDate', requireDoerLogin, (req, res) => {
    const taskId = req.params.taskId;
    const instanceDate = req.params.instanceDate;

    // Render the photo capture interface and pass the task details
    res.render('capture_photo', {
        taskId: taskId,
        instanceDate: instanceDate,
        userName: req.session.userName // Assuming you use this for the header
    });
});
// GET /logout
app.get('/logout', (req, res) => {
    req.session.destroy(err => {
        if (err) {
            console.error('Logout Error:', err);
            return res.send('Error logging out.');
        }
        res.redirect('/');
    });
});

app.listen(port, () => {
    console.log(`Server listening on port ${port} in ${process.env.NODE_ENV || 'development'} mode.`);
});