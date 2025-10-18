/**
 * Checks if a given date is a Sunday.
 * @param {Date} date - The date object.
 * @returns {boolean} True if the date is Sunday (day 0).
 */
const isSunday = (date) => {
    return date.getDay() === 0;
};

/**
 * Finds the next working day (Monday if current day is Sunday).
 * @param {Date} date - The starting date object.
 * @returns {Date} The next working date.
 */
const getNextWorkingDay = (date) => {
    let nextDate = new Date(date);
    // Check only if the date lands on a Sunday
    if (isSunday(nextDate)) {
        // Add 1 day to move from Sunday to Monday
        nextDate.setDate(nextDate.getDate() + 1);
    }
    return nextDate;
};

/**
 * Calculates the next recurrence date based on the current date and frequency.
 * @param {Date} date - The current calculated date.
 * @param {string} frequency - The task frequency code ('D', 'W', 'M', etc.).
 * @returns {Date} The date of the next recurrence.
 */
const advanceDate = (date, frequency) => {
    let nextDate = new Date(date);
    switch (frequency) {
        case 'D': // Daily
            nextDate.setDate(nextDate.getDate() + 1);
            break;
        case 'W': // Weekly
            nextDate.setDate(nextDate.getDate() + 7);
            break;
        case 'M': // Monthly
            nextDate.setMonth(nextDate.getMonth() + 1);
            break;
        case 'EM': // Every other Month (2 months)
            nextDate.setMonth(nextDate.getMonth() + 2);
            break;
        case 'Q': // Quarterly (3 months)
            nextDate.setMonth(nextDate.getMonth() + 3);
            break;
        case 'Y': // Yearly (12 months)
            nextDate.setFullYear(nextDate.getFullYear() + 1);
            break;
        case 'H': // Hourly
            nextDate.setHours(nextDate.getHours() + 1);
            break;
        // 'O' (One-time) is handled outside the loop.
        default:
            // Stop generating if frequency is unknown
            return null; 
    }
    return nextDate;
};

/**
 * Helper to create a local date object from YYYY-MM-DD string without timezone rollback.
 * Uses YYYY/MM/DD and sets the time to noon for robustness.
 */
const createLocalNoonDate = (dateString) => {
    if (!dateString) return null;
    
    // FIX: If dateString is a Date object (from MySQL), convert it to ISO string first.
    let strValue = dateString;
    if (typeof dateString !== 'string') {
        if (dateString instanceof Date) {
            // Use ISO string for reliable time and date information
            strValue = dateString.toISOString();
        } else {
            // Handle other unexpected non-string inputs
            return null;
        }
    }

    // 1. If the input is already a full ISO string (from hourly task or database DATETIME)
    if (strValue.includes('T')) {
        return new Date(strValue);
    }
    
    // 2. For YYYY-MM-DD format (DATE column from database)
    // Convert YYYY-MM-DD to YYYY/MM/DD to force local time interpretation at midnight,
    // then set to noon to ensure the date stays correct regardless of timezone offset.
    const localDate = new Date(strValue.replace(/-/g, '/') + ' 00:00:00');
    localDate.setHours(12, 0, 0, 0); 
    return localDate;
};


/**
 * Calculates a list of upcoming task instances based on frequency, skipping Sundays.
 * @param {Object} task - The base task object (from the database).
 * @param {Date} today - The starting date for generation (usually today's date at midnight or yesterday's).
 * @param {number} count - The number of future instances to generate (e.g., 5).
 * @returns {Array<Object>} An array of task instances with calculated dates.
 */
const generateUpcomingTasks = (task, today, count = 5) => {
    let instances = [];
    
    // Use the new helper to correctly parse the start date
    let startDate = createLocalNoonDate(task.planned_date || task.start_date); 
    if (!startDate) return instances;

    // Adjust 'today' for comparison
    const todayMidnight = new Date(today);
    todayMidnight.setHours(0, 0, 0, 0);

    let tasksGenerated = 0;
    let iterationCount = 0; 
    const maxIterations = 365 * 5; 

    // --- Special case: One-time tasks ('O') ---
    if (task.frequency === 'O') {
        let plannedDate = createLocalNoonDate(task.planned_date);
        if (!plannedDate) return instances;

        // CRITICAL FIX FOR 'O' TASK: Inject the timeline and IST offset for correct date/time.
        const timePart = task.timeline || '00:00';
        const datePart = plannedDate.toISOString().split('T')[0];
        // Force the date object to be parsed as an IST time
        const finalDeadline = new Date(`${datePart} ${timePart}:00+05:30`); 
        // END FIX FOR 'O' TASK

        // Only include if the task is not yet completed/planned, and not in the past
        if (finalDeadline.getTime() >= todayMidnight.getTime()) {
            const instance = {
                ...task,
                // Store the full IST-corrected ISO string
                planned_date_display: finalDeadline.toISOString(), 
                base_task_id: task.id 
            };
            instances.push(instance);
        }
        return instances;
    }

    // --- Recurrence Logic for D, W, M, Q, Y, EM, H ---
    
    // 1. Determine the effective date for this iteration
    let currentDate = createLocalNoonDate(task.planned_date || task.start_date); 
    if (!currentDate) return instances;
    
    // 2. Fast-forward past 'today' if necessary
    while (currentDate.getTime() < todayMidnight.getTime() && iterationCount < maxIterations) {
        let nextRecurrenceDate = advanceDate(currentDate, task.frequency);
        
        if (!nextRecurrenceDate) {
            break; 
        }
        currentDate = nextRecurrenceDate;
        iterationCount++;
    }

    if (iterationCount >= maxIterations) {
        return instances;
    }
    
    // --- Main Generation Loop ---
    while (tasksGenerated < count && iterationCount < maxIterations) {
        
        let effectiveDate = new Date(currentDate);

        // 1. Apply business rule: Skip Sundays or move to Monday
        if (task.frequency !== 'H') { // Only apply to non-hourly tasks
            effectiveDate = getNextWorkingDay(currentDate);
        }

        // --- CRITICAL IST TIMEZONE FIX ---
        // Combine the corrected date (YYYY-MM-DD) with the stored time (HH:MM) and IST offset (+05:30).
        const datePart = effectiveDate.toISOString().split('T')[0];
        const timePart = task.timeline || '00:00';
        // Force the date object to be parsed as an IST time
        const finalDeadline = new Date(`${datePart} ${timePart}:00+05:30`); 
        // --- END CRITICAL IST TIMEZONE FIX ---

        // 2. Check if the final calculated IST deadline falls within the required future range (from today)
        if (finalDeadline.getTime() >= todayMidnight.getTime()) {
            
            // 3. Add the instance
            // Store the full ISO string of the IST deadline.
            const plannedDateString = finalDeadline.toISOString();
            
            const instance = {
                ...task,
                // Use the full ISO string for the planned date display
                planned_date_display: plannedDateString,
                base_task_id: task.id 
            };
            instances.push(instance);
            tasksGenerated++;
        }

        // 4. Advance to the next recurrence date for the next iteration
        let nextRecurrenceDate = advanceDate(currentDate, task.frequency);
        
        if (!nextRecurrenceDate) {
            break; 
        }
        currentDate = nextRecurrenceDate;
        iterationCount++;
    }
    
    // Sort all generated tasks by date before returning
    instances.sort((a, b) => new Date(a.planned_date_display) - new Date(b.planned_date_display));
    
    return instances;
};

module.exports = {
    generateUpcomingTasks,
    isSunday,
    getNextWorkingDay,
    advanceDate,
    createLocalNoonDate
};