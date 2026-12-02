import { appState } from '../state.js';
import { apiFetchShiftPlan, apiSaveShiftPlan } from '../api.js';
import { readAdminEmployeesFromDom, getRecordDateStr, isExpenseOnlyRecord } from '../dom.js';
import { formatCurrency, showToast } from '../utils.js';

const MONTH_NAMES_GR = [
    'Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος',
    'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'
];

const WEEKDAY_SHORT_GR = ['Κυ', 'Δε', 'Τρ', 'Τε', 'Πε', 'Πα', 'Σα'];
const WEEKDAY_FULL_GR = ['Κυριακή', 'Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο'];

const SHIFT_META = {
    morning: {
        icon: '☀️',
        label: 'Πρωί',
        cellCls: 'bg-amber-50/90 hover:bg-amber-100/90 text-amber-900 border-amber-200/90'
    },
    night: {
        icon: '🌙',
        label: 'Βράδυ',
        cellCls: 'bg-indigo-50/90 hover:bg-indigo-100/90 text-indigo-900 border-indigo-200/90'
    },
    split: {
        icon: '⚡',
        label: 'Σπαστό',
        cellCls: 'bg-purple-50/90 hover:bg-purple-100/90 text-purple-900 border-purple-200/90'
    }
};

const escapeHtml = (str) => {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

const deepClone = (obj) => {
    try {
        return structuredClone(obj);
    } catch (e) {
        return JSON.parse(JSON.stringify(obj || {}));
    }
};

const pad2 = (n) => String(n).padStart(2, '0');

const formatCompactEuro = (val) => {
    const num = Number(val) || 0;
    if (Math.abs(num - Math.round(num)) < 0.01) {
        return `${Math.round(num)}€`;
    }
    return `${num.toFixed(1).replace('.', ',')}€`;
};

const formatHoursCompact = (h) => {
    const num = Math.round((Number(h) || 0) * 100) / 100;
    return Number.isInteger(num) ? `${num}` : `${num.toString().replace('.', ',')}`;
};

// Εσωτερική κατάσταση του Shift Planner (απομονωμένη από το appState μέχρι το "OK / Αποθήκευση")
const plannerState = {
    containerEl: null,
    onPlanSaved: null,
    year: null,
    month: null, // 1-12
    clickMode: 'edit', // 'edit' | 'cycle' | 'off' | 'morning' | 'night' | 'split'
    isLoading: false,
    isSaving: false,

    // Τελευταίο αποθηκευμένο snapshot από τον server
    saved: {
        monthly_target: 0,
        include_ika: false,
        overrides: {},
        updated_at: null
    },

    // Ζωντανό Draft (προσομοίωση) — ΔΕΝ γράφεται πουθενά πριν το OK / Αποθήκευση
    draft: {
        monthly_target: 0,
        include_ika: false,
        overrides: {}
    },

    // Κατάσταση modal επεξεργασίας κελιού
    activeCell: null // { empName, dateStr, dayOfWeek }
};

const getActiveYm = () => {
    const d = appState.currentDate || new Date();
    return {
        year: d.getFullYear(),
        month: d.getMonth() + 1 // 1-12
    };
};

// Ανάλυση κλεισμένων ημερών (ημέρες με τουλάχιστον ένα κλείσιμο ταμείου ή καταχωρημένο προσωπικό)
const buildClosedDaysMap = (year, month, employees) => {
    const ymPrefix = `${year}-${pad2(month)}-`;
    const records = Array.isArray(appState.currentMonthlyRecords) ? appState.currentMonthlyRecords : [];

    // Fallback ημερομίσθιο για παλιές εγγραφές string στο worked_employees (ίδια λογική με app.js)
    const fallbackWageMap = {};
    employees.forEach(emp => {
        let fallbackHours = 8;
        const firstDayKey = Object.keys(emp.schedule || {})[0];
        if (firstDayKey !== undefined) {
            fallbackHours = parseFloat(emp.schedule[firstDayKey]?.hours) || 0;
        }
        fallbackWageMap[emp.name] = (parseFloat(emp.hourly_rate) || 0) * fallbackHours;
    });

    const groupedByDate = {};
    records.forEach(rec => {
        const dateStr = getRecordDateStr(rec.date);
        if (!dateStr || !dateStr.startsWith(ymPrefix)) return;
        if (!groupedByDate[dateStr]) groupedByDate[dateStr] = [];
        groupedByDate[dateStr].push(rec);
    });

    const closedDays = {};
    Object.entries(groupedByDate).forEach(([dateStr, dayRecords]) => {
        let hasClosureOrStaff = false;
        const byEmployee = {};
        const seenLegacy = new Set();
        let totalActualCost = 0;

        dayRecords.forEach(rec => {
            let worked = [];
            try {
                worked = typeof rec.worked_employees === 'string'
                    ? JSON.parse(rec.worked_employees)
                    : (rec.worked_employees || []);
            } catch (e) {
                worked = [];
            }

            if (!isExpenseOnlyRecord(rec) || (Array.isArray(worked) && worked.length > 0)) {
                hasClosureOrStaff = true;
            }

            if (Array.isArray(worked)) {
                worked.forEach(item => {
                    const isObj = typeof item === 'object' && item !== null;
                    const empName = isObj ? String(item.staff_id || '').trim() : String(item || '').trim();
                    if (!empName) return;

                    if (!isObj && seenLegacy.has(empName)) return;
                    seenLegacy.add(empName);

                    const cost = isObj ? (parseFloat(item.total_cost) || 0) : (fallbackWageMap[empName] || 0);
                    const hours = isObj ? (parseFloat(item.hours_worked) || 0) : 8;
                    const shift = isObj && item.shift_type ? item.shift_type : 'morning';

                    if (!byEmployee[empName]) {
                        byEmployee[empName] = {
                            hours: 0,
                            cost: 0,
                            shifts: [],
                            timeRanges: []
                        };
                    }
                    byEmployee[empName].hours += hours;
                    byEmployee[empName].cost += cost;
                    if (!byEmployee[empName].shifts.includes(shift)) {
                        byEmployee[empName].shifts.push(shift);
                    }
                    if (isObj) {
                        if (item.time_from && item.time_to) {
                            byEmployee[empName].timeRanges.push(`${item.time_from}-${item.time_to}`);
                        }
                        if (item.time_from_2 && item.time_to_2) {
                            byEmployee[empName].timeRanges.push(`${item.time_from_2}-${item.time_to_2}`);
                        }
                    }
                    totalActualCost += cost;
                });
            }
        });

        if (hasClosureOrStaff) {
            const knownNames = new Set(employees.map(e => e.name));
            let archivedCost = 0;
            let archivedHours = 0;
            const archivedNames = [];
            Object.entries(byEmployee).forEach(([empName, info]) => {
                if (!knownNames.has(empName)) {
                    archivedCost += info.cost;
                    archivedHours += info.hours;
                    archivedNames.push(empName);
                }
            });

            closedDays[dateStr] = {
                isLocked: true,
                byEmployee,
                totalActualCost,
                archivedCost,
                archivedHours,
                archivedNames,
                recordsCount: dayRecords.length
            };
        }
    });

    return closedDays;
};

// Εύρεση προεπιλεγμένων ωρών & ωραρίων ενός εργαζομένου (χρήσιμο όταν αλλάζει από Ρεπό σε Εργασία)
const getEmployeeTypicalWorkPreset = (emp, dayOfWeek, targetShift = null) => {
    const dayKey = String(dayOfWeek);
    const sameDay = emp.schedule?.[dayKey];
    if (sameDay && (!targetShift || sameDay.shift === targetShift)) {
        return {
            shift: targetShift || sameDay.shift || 'morning',
            hours: parseFloat(sameDay.hours) || 8,
            time_from: sameDay.time_from || '',
            time_to: sameDay.time_to || '',
            time_from_2: sameDay.time_from_2 || '',
            time_to_2: sameDay.time_to_2 || ''
        };
    }

    const scheduledDays = Object.values(emp.schedule || {});
    if (targetShift) {
        const sameShift = scheduledDays.find(d => d.shift === targetShift);
        if (sameShift) {
            return {
                shift: targetShift,
                hours: parseFloat(sameShift.hours) || 8,
                time_from: sameShift.time_from || '',
                time_to: sameShift.time_to || '',
                time_from_2: sameShift.time_from_2 || '',
                time_to_2: sameShift.time_to_2 || ''
            };
        }
    }

    if (scheduledDays.length > 0) {
        const first = scheduledDays[0];
        return {
            shift: targetShift || first.shift || 'morning',
            hours: parseFloat(first.hours) || 8,
            time_from: targetShift && first.shift !== targetShift ? '' : (first.time_from || ''),
            time_to: targetShift && first.shift !== targetShift ? '' : (first.time_to || ''),
            time_from_2: targetShift && first.shift !== targetShift ? '' : (first.time_from_2 || ''),
            time_to_2: targetShift && first.shift !== targetShift ? '' : (first.time_to_2 || '')
        };
    }

    return {
        shift: targetShift || 'morning',
        hours: 8,
        time_from: '',
        time_to: '',
        time_from_2: '',
        time_to_2: ''
    };
};

// Επίλυση κατάστασης κελιού για ανοιχτή ημέρα βάσει ενός overrides map
const resolveOpenCell = (emp, dateStr, dayOfWeek, overridesMap) => {
    const defaultDay = emp.schedule?.[String(dayOfWeek)] || null;
    const override = overridesMap?.[dateStr]?.[emp.name] || null;

    if (override) {
        if (override.status === 'off') {
            return {
                status: 'off',
                shift: null,
                hours: 0,
                cost: 0,
                time_from: '',
                time_to: '',
                time_from_2: '',
                time_to_2: '',
                isOverride: true
            };
        }
        if (override.status === 'work') {
            const hours = parseFloat(override.hours) || 0;
            return {
                status: 'work',
                shift: override.shift || 'morning',
                hours,
                cost: (parseFloat(emp.hourly_rate) || 0) * hours,
                time_from: override.time_from || '',
                time_to: override.time_to || '',
                time_from_2: override.time_from_2 || '',
                time_to_2: override.time_to_2 || '',
                isOverride: true
            };
        }
    }

    if (defaultDay) {
        const hours = parseFloat(defaultDay.hours) || 0;
        return {
            status: 'work',
            shift: defaultDay.shift || 'morning',
            hours,
            cost: (parseFloat(emp.hourly_rate) || 0) * hours,
            time_from: defaultDay.time_from || '',
            time_to: defaultDay.time_to || '',
            time_from_2: defaultDay.time_from_2 || '',
            time_to_2: defaultDay.time_to_2 || '',
            isOverride: false
        };
    }

    return {
        status: 'off',
        shift: null,
        hours: 0,
        cost: 0,
        time_from: '',
        time_to: '',
        time_from_2: '',
        time_to_2: '',
        isOverride: false
    };
};

const cellsAreEqual = (a, b) => {
    if (!a || !b) return false;
    if (a.status !== b.status) return false;
    if (a.status === 'off') return true;
    return (
        (a.shift || 'morning') === (b.shift || 'morning') &&
        Math.abs((parseFloat(a.hours) || 0) - (parseFloat(b.hours) || 0)) < 0.001 &&
        (a.time_from || '') === (b.time_from || '') &&
        (a.time_to || '') === (b.time_to || '') &&
        (a.time_from_2 || '') === (b.time_from_2 || '') &&
        (a.time_to_2 || '') === (b.time_to_2 || '')
    );
};

// Εφαρμογή αλλαγής στο draftOverrides με αυτόματη κανονικοποίηση (αν ισούται με το βασικό εβδομαδιαίο πρότυπο, αφαιρείται το override)
const setDraftCellOverride = (emp, dateStr, dayOfWeek, nextEntry) => {
    const defaultCell = resolveOpenCell(emp, dateStr, dayOfWeek, {});
    const candidateCell = nextEntry === null
        ? defaultCell
        : (nextEntry.status === 'off'
            ? { status: 'off', shift: null, hours: 0, time_from: '', time_to: '', time_from_2: '', time_to_2: '' }
            : {
                status: 'work',
                shift: nextEntry.shift || 'morning',
                hours: Math.max(0, Math.min(24, Math.round((parseFloat(nextEntry.hours) || 0) * 100) / 100)),
                time_from: nextEntry.time_from || '',
                time_to: nextEntry.time_to || '',
                time_from_2: nextEntry.time_from_2 || '',
                time_to_2: nextEntry.time_to_2 || ''
            });

    if (cellsAreEqual(defaultCell, candidateCell)) {
        if (plannerState.draft.overrides[dateStr]) {
            delete plannerState.draft.overrides[dateStr][emp.name];
            if (Object.keys(plannerState.draft.overrides[dateStr]).length === 0) {
                delete plannerState.draft.overrides[dateStr];
            }
        }
        return;
    }

    if (!plannerState.draft.overrides[dateStr]) {
        plannerState.draft.overrides[dateStr] = {};
    }

    if (candidateCell.status === 'off') {
        plannerState.draft.overrides[dateStr][emp.name] = { status: 'off' };
    } else {
        plannerState.draft.overrides[dateStr][emp.name] = {
            status: 'work',
            shift: candidateCell.shift,
            hours: candidateCell.hours,
            time_from: candidateCell.time_from,
            time_to: candidateCell.time_to,
            time_from_2: candidateCell.time_from_2,
            time_to_2: candidateCell.time_to_2
        };
    }
};

// Πλήρης υπολογισμός πίνακα (ημέρες, εργαζόμενοι, σύνολα, διαφορές σεναρίου)
const computeMonthMetrics = (year, month, employees, closedDays, overridesMap) => {
    const daysInMonth = new Date(year, month, 0).getDate();
    const days = [];
    const empTotals = {};

    employees.forEach(emp => {
        empTotals[emp.name] = {
            name: emp.name,
            hourly_rate: emp.hourly_rate,
            workDays: 0,
            offDays: 0,
            lockedWorkDays: 0,
            totalHours: 0,
            totalNetCost: 0
        };
    });

    let totalClosedNetCost = 0;
    let totalPlannedNetCost = 0;
    let totalHours = 0;
    let totalArchivedNetCost = 0;
    let closedDaysCount = 0;
    let openDaysCount = 0;

    for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${year}-${pad2(month)}-${pad2(day)}`;
        const dateObj = new Date(year, month - 1, day);
        const dayOfWeek = dateObj.getDay();
        const closedInfo = closedDays[dateStr] || null;
        const isLocked = Boolean(closedInfo);

        if (isLocked) closedDaysCount++;
        else openDaysCount++;

        let dayNetCost = 0;
        let dayHours = 0;
        let dayWorkersCount = 0;
        let morningCount = 0;
        let nightCount = 0;
        let splitCount = 0;
        const cellsByEmp = {};

        employees.forEach(emp => {
            if (isLocked) {
                const actual = closedInfo.byEmployee[emp.name] || null;
                if (actual) {
                    const primaryShift = actual.shifts.length > 1 ? 'split' : (actual.shifts[0] || 'morning');
                    cellsByEmp[emp.name] = {
                        locked: true,
                        status: 'work',
                        shift: primaryShift,
                        hours: actual.hours,
                        cost: actual.cost,
                        timeRanges: actual.timeRanges
                    };
                    empTotals[emp.name].workDays += 1;
                    empTotals[emp.name].lockedWorkDays += 1;
                    empTotals[emp.name].totalHours += actual.hours;
                    empTotals[emp.name].totalNetCost += actual.cost;

                    dayNetCost += actual.cost;
                    dayHours += actual.hours;
                    dayWorkersCount += 1;
                    if (primaryShift === 'morning') morningCount++;
                    else if (primaryShift === 'night') nightCount++;
                    else splitCount++;
                } else {
                    cellsByEmp[emp.name] = {
                        locked: true,
                        status: 'off',
                        shift: null,
                        hours: 0,
                        cost: 0,
                        timeRanges: []
                    };
                    empTotals[emp.name].offDays += 1;
                }
            } else {
                const cell = resolveOpenCell(emp, dateStr, dayOfWeek, overridesMap);
                cellsByEmp[emp.name] = {
                    locked: false,
                    ...cell
                };

                if (cell.status === 'work') {
                    empTotals[emp.name].workDays += 1;
                    empTotals[emp.name].totalHours += cell.hours;
                    empTotals[emp.name].totalNetCost += cell.cost;

                    dayNetCost += cell.cost;
                    dayHours += cell.hours;
                    dayWorkersCount += 1;
                    if (cell.shift === 'morning') morningCount++;
                    else if (cell.shift === 'night') nightCount++;
                    else splitCount++;
                } else {
                    empTotals[emp.name].offDays += 1;
                }
            }
        });

        if (isLocked && closedInfo.archivedCost > 0) {
            dayNetCost += closedInfo.archivedCost;
            dayHours += closedInfo.archivedHours;
            totalArchivedNetCost += closedInfo.archivedCost;
        }

        if (isLocked) totalClosedNetCost += dayNetCost;
        else totalPlannedNetCost += dayNetCost;

        totalHours += dayHours;

        days.push({
            day,
            dateStr,
            dayOfWeek,
            weekdayShort: WEEKDAY_SHORT_GR[dayOfWeek],
            weekdayFull: WEEKDAY_FULL_GR[dayOfWeek],
            isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
            isLocked,
            closedInfo,
            dayNetCost,
            dayHours,
            dayWorkersCount,
            morningCount,
            nightCount,
            splitCount,
            cellsByEmp
        });
    }

    return {
        daysInMonth,
        days,
        empTotals,
        totalClosedNetCost,
        totalPlannedNetCost,
        totalMonthNetCost: totalClosedNetCost + totalPlannedNetCost,
        totalHours,
        totalArchivedNetCost,
        closedDaysCount,
        openDaysCount
    };
};

// Έλεγχος αν υπάρχουν μη αποθηκευμένες αλλαγές (Draft vs Saved)
const computeDiffSummary = (employees, closedDays, draftMetrics, savedMetrics) => {
    let changedCellsCount = 0;
    const changedCellKeys = new Set();

    draftMetrics.days.forEach((d, idx) => {
        if (d.isLocked) return;
        const savedDay = savedMetrics.days[idx];
        employees.forEach(emp => {
            const dc = d.cellsByEmp[emp.name];
            const sc = savedDay.cellsByEmp[emp.name];
            if (!cellsAreEqual(dc, sc)) {
                changedCellsCount++;
                changedCellKeys.add(`${d.dateStr}__${emp.name}`);
            }
        });
    });

    const targetChanged = Math.abs((parseFloat(plannerState.draft.monthly_target) || 0) - (parseFloat(plannerState.saved.monthly_target) || 0)) >= 0.01;
    const ikaChanged = Boolean(plannerState.draft.include_ika) !== Boolean(plannerState.saved.include_ika);
    const isDirty = changedCellsCount > 0 || targetChanged || ikaChanged;

    return {
        isDirty,
        changedCellsCount,
        changedCellKeys,
        targetChanged,
        ikaChanged
    };
};

export const hasUnsavedShiftPlannerChanges = () => {
    if (!plannerState.year || !plannerState.month) return false;
    const employees = readAdminEmployeesFromDom();
    const closedDays = buildClosedDaysMap(plannerState.year, plannerState.month, employees);
    const draftMetrics = computeMonthMetrics(plannerState.year, plannerState.month, employees, closedDays, plannerState.draft.overrides);
    const savedMetrics = computeMonthMetrics(plannerState.year, plannerState.month, employees, closedDays, plannerState.saved.overrides);
    return computeDiffSummary(employees, closedDays, draftMetrics, savedMetrics).isDirty;
};

export const discardShiftPlannerDraft = () => {
    plannerState.draft = {
        monthly_target: plannerState.saved.monthly_target || 0,
        include_ika: Boolean(plannerState.saved.include_ika),
        overrides: deepClone(plannerState.saved.overrides || {})
    };
    renderShiftPlanner();
};

const syncPlanToAppState = (plan) => {
    appState.currentMonthShiftPlan = {
        year: plan.year,
        month: plan.month,
        monthly_target: parseFloat(plan.monthly_target) || 0,
        include_ika: Boolean(plan.include_ika),
        overrides: deepClone(plan.overrides || {}),
        updated_at: plan.updated_at || null
    };
};

export const loadShiftPlanForCurrentMonth = async ({ preserveDraftIfDirty = false } = {}) => {
    const { year, month } = getActiveYm();
    const isSameMonth = plannerState.year === year && plannerState.month === month;
    const shouldKeepDraft = preserveDraftIfDirty && isSameMonth && hasUnsavedShiftPlannerChanges();

    plannerState.year = year;
    plannerState.month = month;
    plannerState.isLoading = true;
    renderShiftPlanner();

    try {
        const res = await apiFetchShiftPlan(year, month);
        if (res && res.ok) {
            const data = await res.json();
            const normalized = {
                year: Number(data.year) || year,
                month: Number(data.month) || month,
                monthly_target: parseFloat(data.monthly_target) || 0,
                include_ika: Boolean(data.include_ika),
                overrides: (data.overrides && typeof data.overrides === 'object' && !Array.isArray(data.overrides)) ? data.overrides : {},
                updated_at: data.updated_at || null
            };
            syncPlanToAppState(normalized);
            plannerState.saved = {
                monthly_target: normalized.monthly_target,
                include_ika: normalized.include_ika,
                overrides: deepClone(normalized.overrides),
                updated_at: normalized.updated_at
            };
            if (!shouldKeepDraft) {
                plannerState.draft = {
                    monthly_target: normalized.monthly_target,
                    include_ika: normalized.include_ika,
                    overrides: deepClone(normalized.overrides)
                };
            }
        } else {
            const fallback = { year, month, monthly_target: 0, include_ika: false, overrides: {}, updated_at: null };
            syncPlanToAppState(fallback);
            plannerState.saved = { monthly_target: 0, include_ika: false, overrides: {}, updated_at: null };
            if (!shouldKeepDraft) {
                plannerState.draft = { monthly_target: 0, include_ika: false, overrides: {} };
            }
        }
    } catch (err) {
        console.error('Error loading shift plan:', err);
    } finally {
        plannerState.isLoading = false;
        renderShiftPlanner();
    }
};

export const refreshShiftPlannerView = () => {
    const { year, month } = getActiveYm();
    if (plannerState.year !== year || plannerState.month !== month) {
        loadShiftPlanForCurrentMonth({ preserveDraftIfDirty: false });
        return;
    }
    renderShiftPlanner();
};

// Αποθήκευση ΜΟΝΟ όταν πατηθεί "OK / Αποθήκευση"
const saveShiftPlanToServer = async () => {
    if (plannerState.isSaving) return;
    const { year, month } = getActiveYm();

    // Φιλτράρουμε τυχόν overrides που αντιστοιχούν σε κλεισμένες ημέρες ώστε να μην κρατάμε περιττά δεδομένα
    const employees = readAdminEmployeesFromDom();
    const closedDays = buildClosedDaysMap(year, month, employees);
    const cleanOverridesToSave = {};
    Object.entries(plannerState.draft.overrides || {}).forEach(([dateStr, dayMap]) => {
        if (closedDays[dateStr]) return;
        if (dayMap && typeof dayMap === 'object' && Object.keys(dayMap).length > 0) {
            cleanOverridesToSave[dateStr] = dayMap;
        }
    });

    const payload = {
        monthly_target: Math.max(0, parseFloat(plannerState.draft.monthly_target) || 0),
        include_ika: Boolean(plannerState.draft.include_ika),
        overrides: cleanOverridesToSave
    };

    plannerState.isSaving = true;
    renderShiftPlanner();

    try {
        const res = await apiSaveShiftPlan(year, month, payload);
        const data = await res.json();
        if (res.ok && data && data.plan) {
            const savedPlan = {
                year: Number(data.plan.year) || year,
                month: Number(data.plan.month) || month,
                monthly_target: parseFloat(data.plan.monthly_target) || 0,
                include_ika: Boolean(data.plan.include_ika),
                overrides: data.plan.overrides || {},
                updated_at: data.plan.updated_at || null
            };
            syncPlanToAppState(savedPlan);
            plannerState.saved = {
                monthly_target: savedPlan.monthly_target,
                include_ika: savedPlan.include_ika,
                overrides: deepClone(savedPlan.overrides),
                updated_at: savedPlan.updated_at
            };
            plannerState.draft = {
                monthly_target: savedPlan.monthly_target,
                include_ika: savedPlan.include_ika,
                overrides: deepClone(savedPlan.overrides)
            };

            showToast('Το πλάνο βαρδιών αποθηκεύτηκε και ενημέρωσε το κύριο ημερολόγιο!', 'success');

            if (typeof plannerState.onPlanSaved === 'function') {
                plannerState.onPlanSaved(savedPlan);
            }
        } else {
            showToast(data?.error || 'Σφάλμα κατά την αποθήκευση του πλάνου βαρδιών.', 'error');
        }
    } catch (err) {
        console.error('Error saving shift plan:', err);
        showToast('Αδυναμία επικοινωνίας με τον διακομιστή.', 'error');
    } finally {
        plannerState.isSaving = false;
        renderShiftPlanner();
    }
};

// --- Modal Επεξεργασίας Κελιού (Λεπτομερής Ρύθμιση: Ρεπό / Πρωί / Βράδυ / Σπαστό / Ώρες / Ωράριο) ---
const ensureCellEditorModal = () => {
    let modal = document.getElementById('shiftPlannerCellModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'shiftPlannerCellModal';
    modal.className = 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm transition-opacity hidden flex items-end sm:items-center justify-center p-0 sm:p-4 z-[70]';
    modal.innerHTML = `
        <div class="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl max-h-[92dvh] flex flex-col overflow-hidden shadow-2xl border border-slate-200/80">
            <div class="w-12 h-1.5 bg-slate-300 rounded-full mx-auto mt-2.5 mb-1 sm:hidden flex-shrink-0"></div>
            <div class="flex justify-between items-center px-5 pt-3 pb-3 border-b border-slate-100 flex-shrink-0">
                <div class="min-w-0">
                    <h3 id="spCellModalTitle" class="text-base sm:text-lg font-bold text-slate-900 truncate">Επεξεργασία Βάρδιας</h3>
                    <p id="spCellModalSubtitle" class="text-xs text-slate-500 mt-0.5"></p>
                </div>
                <button type="button" id="spCellModalCloseIcon" class="text-slate-400 hover:text-rose-500 w-9 h-9 flex items-center justify-center rounded-full hover:bg-slate-100 text-2xl leading-none transition-colors">&times;</button>
            </div>

            <div class="px-5 py-4 overflow-y-auto space-y-4">
                <!-- Επιλογή Κατάστασης / Βάρδιας -->
                <div>
                    <label class="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Κατάσταση / Βάρδια</label>
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2" id="spCellStatusGrid">
                        <button type="button" data-sp-choice="off" class="sp-choice-btn py-2.5 px-2 rounded-xl border text-xs font-bold transition-all flex flex-col items-center gap-1">
                            <span class="text-base">🚫</span><span>Ρεπό</span>
                        </button>
                        <button type="button" data-sp-choice="morning" class="sp-choice-btn py-2.5 px-2 rounded-xl border text-xs font-bold transition-all flex flex-col items-center gap-1">
                            <span class="text-base">☀️</span><span>Πρωί</span>
                        </button>
                        <button type="button" data-sp-choice="night" class="sp-choice-btn py-2.5 px-2 rounded-xl border text-xs font-bold transition-all flex flex-col items-center gap-1">
                            <span class="text-base">🌙</span><span>Βράδυ</span>
                        </button>
                        <button type="button" data-sp-choice="split" class="sp-choice-btn py-2.5 px-2 rounded-xl border text-xs font-bold transition-all flex flex-col items-center gap-1">
                            <span class="text-base">⚡</span><span>Σπαστό</span>
                        </button>
                    </div>
                </div>

                <!-- Ώρες & Ακριβές Ωράριο (κρύβεται σε Ρεπό) -->
                <div id="spCellWorkFields" class="space-y-4">
                    <div>
                        <div class="flex items-center justify-between gap-2 mb-1.5">
                            <label for="spCellHoursInput" class="block text-xs font-semibold uppercase tracking-wider text-slate-500">Ώρες Εργασίας</label>
                            <div class="flex items-center gap-1">
                                <button type="button" data-sp-quick-hours="4" class="sp-quick-hours text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors">4ω</button>
                                <button type="button" data-sp-quick-hours="6" class="sp-quick-hours text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors">6ω</button>
                                <button type="button" data-sp-quick-hours="8" class="sp-quick-hours text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors">8ω</button>
                                <button type="button" data-sp-quick-hours="10" class="sp-quick-hours text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors">10ω</button>
                            </div>
                        </div>
                        <input type="number" id="spCellHoursInput" inputmode="decimal" min="0" max="24" step="0.5" class="w-full px-3.5 py-2.5 text-base sm:text-sm bg-slate-50/50 border border-slate-300 rounded-xl focus:bg-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none tabular-nums font-semibold">
                    </div>

                    <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80 space-y-2.5">
                        <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">⏱️ Ακριβές Ωράριο (Προαιρετικό)</p>
                        <div class="grid grid-cols-2 gap-2.5">
                            <div>
                                <label class="block text-[10px] font-bold text-slate-500 mb-1">Από</label>
                                <input type="time" id="spCellTimeFrom" class="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm tabular-nums outline-none focus:border-primary">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-slate-500 mb-1">Έως</label>
                                <input type="time" id="spCellTimeTo" class="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm tabular-nums outline-none focus:border-primary">
                            </div>
                        </div>
                        <div id="spCellSplitTimeRow" class="grid grid-cols-2 gap-2.5 pt-1 border-t border-slate-200/70">
                            <div>
                                <label class="block text-[10px] font-bold text-slate-500 mb-1">Από (2η βάρδια)</label>
                                <input type="time" id="spCellTimeFrom2" class="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm tabular-nums outline-none focus:border-primary">
                            </div>
                            <div>
                                <label class="block text-[10px] font-bold text-slate-500 mb-1">Έως (2η βάρδια)</label>
                                <input type="time" id="spCellTimeTo2" class="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm tabular-nums outline-none focus:border-primary">
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Ζωντανή Προεπισκόπηση Κόστους Κελιού -->
                <div class="bg-blue-50/60 border border-blue-200/70 rounded-xl p-3 flex items-center justify-between text-xs tabular-nums">
                    <div>
                        <span class="font-semibold text-slate-700 block">Εκτίμηση Κόστους Ημέρας</span>
                        <span id="spCellCostBreakdown" class="text-[11px] text-slate-500">Καθαρό + ΙΚΑ (+35%)</span>
                    </div>
                    <span id="spCellCostPreview" class="text-base font-bold text-primary">0,00 €</span>
                </div>
            </div>

            <div class="px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
                <button type="button" id="spCellResetDefaultBtn" class="text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-200 px-3 py-2 rounded-xl transition-colors">
                    ↩️ Βασικό Πρόγραμμα
                </button>
                <div class="flex items-center gap-2 ml-auto">
                    <button type="button" id="spCellCancelBtn" class="px-3.5 py-2 rounded-xl bg-slate-200/80 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-semibold transition-colors">
                        Ακύρωση
                    </button>
                    <button type="button" id="spCellApplyBtn" class="px-4 py-2 rounded-xl bg-primary hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition-colors">
                        Εφαρμογή στη Δοκιμή
                    </button>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    const closeModal = () => {
        modal.classList.add('hidden');
        plannerState.activeCell = null;
    };

    const getSelectedChoice = () => modal.dataset.selectedChoice || 'off';

    const updateModalPreview = () => {
        const active = plannerState.activeCell;
        if (!active) return;
        const choice = getSelectedChoice();
        const workFields = modal.querySelector('#spCellWorkFields');
        const hoursInput = modal.querySelector('#spCellHoursInput');
        const costPreview = modal.querySelector('#spCellCostPreview');
        const costBreakdown = modal.querySelector('#spCellCostBreakdown');

        modal.querySelectorAll('.sp-choice-btn').forEach(btn => {
            const c = btn.dataset.spChoice;
            const isSelected = c === choice;
            btn.className = 'sp-choice-btn py-2.5 px-2 rounded-xl border text-xs font-bold transition-all flex flex-col items-center gap-1 ' + (
                isSelected
                    ? (c === 'off'
                        ? 'bg-slate-800 text-white border-slate-800 shadow-sm'
                        : c === 'morning'
                        ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                        : c === 'night'
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                        : 'bg-purple-600 text-white border-purple-600 shadow-sm')
                    : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
            );
        });

        if (choice === 'off') {
            workFields.classList.add('hidden');
            costPreview.textContent = formatCurrency(0);
            costBreakdown.textContent = 'Ρεπό — 0 ώρες εργασίας';
        } else {
            workFields.classList.remove('hidden');
            const hrs = parseFloat(hoursInput.value) || 0;
            const netCost = (active.hourly_rate || 0) * hrs;
            const ikaCost = netCost * (appState.LABOR_BURDEN_RATE || 1.35);
            const mainCost = plannerState.draft.include_ika ? ikaCost : netCost;
            costPreview.textContent = formatCurrency(mainCost);
            costBreakdown.textContent = `Καθαρό: ${formatCurrency(netCost)} • Με +35% ΙΚΑ: ${formatCurrency(ikaCost)}`;
        }
    };

    const recalcHoursFromTimes = () => {
        const tFrom = modal.querySelector('#spCellTimeFrom').value;
        const tTo = modal.querySelector('#spCellTimeTo').value;
        const tFrom2 = modal.querySelector('#spCellTimeFrom2').value;
        const tTo2 = modal.querySelector('#spCellTimeTo2').value;
        const hoursInput = modal.querySelector('#spCellHoursInput');

        let diff1 = 0;
        let diff2 = 0;
        let detected = getSelectedChoice();

        if (tFrom) {
            const [fh] = tFrom.split(':').map(Number);
            detected = (fh >= 5 && fh < 16) ? 'morning' : 'night';
        }
        if (tFrom && tTo) {
            const [fh, fm] = tFrom.split(':').map(Number);
            const [th, tm] = tTo.split(':').map(Number);
            let fDec = fh + fm / 60;
            let tDec = th + tm / 60;
            if (tDec < fDec) tDec += 24;
            diff1 = tDec - fDec;
        }
        if (tFrom2 || tTo2) {
            detected = 'split';
        }
        if (tFrom2 && tTo2) {
            const [fh, fm] = tFrom2.split(':').map(Number);
            const [th, tm] = tTo2.split(':').map(Number);
            let fDec = fh + fm / 60;
            let tDec = th + tm / 60;
            if (tDec < fDec) tDec += 24;
            diff2 = tDec - fDec;
        }

        const total = diff1 + diff2;
        if (total > 0) {
            hoursInput.value = (Math.round(total * 100) / 100).toString();
        }
        if (detected && detected !== 'off') {
            modal.dataset.selectedChoice = detected;
        }
        updateModalPreview();
    };

    modal.querySelectorAll('.sp-choice-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const nextChoice = btn.dataset.spChoice;
            const prevChoice = getSelectedChoice();
            modal.dataset.selectedChoice = nextChoice;
            if (prevChoice === 'off' && nextChoice !== 'off') {
                const hoursInput = modal.querySelector('#spCellHoursInput');
                if (!parseFloat(hoursInput.value)) {
                    hoursInput.value = String(plannerState.activeCell?.typicalHours || 8);
                }
            }
            updateModalPreview();
        });
    });

    modal.querySelectorAll('.sp-quick-hours').forEach(btn => {
        btn.addEventListener('click', () => {
            modal.querySelector('#spCellHoursInput').value = btn.dataset.spQuickHours;
            updateModalPreview();
        });
    });

    modal.querySelector('#spCellHoursInput').addEventListener('input', updateModalPreview);
    ['#spCellTimeFrom', '#spCellTimeTo', '#spCellTimeFrom2', '#spCellTimeTo2'].forEach(sel => {
        modal.querySelector(sel).addEventListener('input', recalcHoursFromTimes);
    });

    modal.querySelector('#spCellModalCloseIcon').addEventListener('click', closeModal);
    modal.querySelector('#spCellCancelBtn').addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
            closeModal();
        }
    });

    modal.querySelector('#spCellResetDefaultBtn').addEventListener('click', () => {
        const active = plannerState.activeCell;
        if (!active) return;
        const employees = readAdminEmployeesFromDom();
        const emp = employees.find(e => e.name === active.empName);
        if (emp) {
            setDraftCellOverride(emp, active.dateStr, active.dayOfWeek, null);
        }
        closeModal();
        renderShiftPlanner();
    });

    modal.querySelector('#spCellApplyBtn').addEventListener('click', () => {
        const active = plannerState.activeCell;
        if (!active) return;
        const employees = readAdminEmployeesFromDom();
        const emp = employees.find(e => e.name === active.empName);
        if (!emp) {
            closeModal();
            return;
        }

        const choice = getSelectedChoice();
        if (choice === 'off') {
            setDraftCellOverride(emp, active.dateStr, active.dayOfWeek, { status: 'off' });
        } else {
            const hrs = parseFloat(modal.querySelector('#spCellHoursInput').value);
            if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 24) {
                showToast('Εισάγετε έγκυρες ώρες εργασίας (μεγαλύτερες από 0 και έως 24).', 'warning');
                return;
            }
            setDraftCellOverride(emp, active.dateStr, active.dayOfWeek, {
                status: 'work',
                shift: choice,
                hours: hrs,
                time_from: modal.querySelector('#spCellTimeFrom').value || '',
                time_to: modal.querySelector('#spCellTimeTo').value || '',
                time_from_2: modal.querySelector('#spCellTimeFrom2').value || '',
                time_to_2: modal.querySelector('#spCellTimeTo2').value || ''
            });
        }
        closeModal();
        renderShiftPlanner();
    });

    modal._updateModalPreview = updateModalPreview;
    return modal;
};

const openCellEditorModal = (emp, dateStr, dayOfWeek) => {
    const modal = ensureCellEditorModal();
    const current = resolveOpenCell(emp, dateStr, dayOfWeek, plannerState.draft.overrides);
    const preset = getEmployeeTypicalWorkPreset(emp, dayOfWeek);

    const [y, m, d] = dateStr.split('-').map(Number);
    const niceDate = `${WEEKDAY_FULL_GR[dayOfWeek]} ${d}/${m}/${y}`;

    plannerState.activeCell = {
        empName: emp.name,
        hourly_rate: emp.hourly_rate,
        dateStr,
        dayOfWeek,
        typicalHours: preset.hours || 8
    };

    modal.querySelector('#spCellModalTitle').textContent = `👤 ${emp.name}`;
    modal.querySelector('#spCellModalSubtitle').textContent = `${niceDate} • Ωρομίσθιο: ${formatCurrency(emp.hourly_rate)}/ώρα`;

    modal.dataset.selectedChoice = current.status === 'off' ? 'off' : (current.shift || 'morning');
    modal.querySelector('#spCellHoursInput').value = current.status === 'work' ? String(current.hours) : String(preset.hours || 8);
    modal.querySelector('#spCellTimeFrom').value = current.status === 'work' ? (current.time_from || '') : (preset.time_from || '');
    modal.querySelector('#spCellTimeTo').value = current.status === 'work' ? (current.time_to || '') : (preset.time_to || '');
    modal.querySelector('#spCellTimeFrom2').value = current.status === 'work' ? (current.time_from_2 || '') : (preset.time_from_2 || '');
    modal.querySelector('#spCellTimeTo2').value = current.status === 'work' ? (current.time_to_2 || '') : (preset.time_to_2 || '');

    modal._updateModalPreview();
    modal.classList.remove('hidden');
};

// Γρήγορη ενέργεια κελιού (ανάλογα με το επιλεγμένο εργαλείο/πινέλο)
const handleOpenCellClick = (emp, dateStr, dayOfWeek, forceOpenEditor = false) => {
    const mode = forceOpenEditor ? 'edit' : plannerState.clickMode;
    if (mode === 'edit') {
        openCellEditorModal(emp, dateStr, dayOfWeek);
        return;
    }

    if (mode === 'off') {
        setDraftCellOverride(emp, dateStr, dayOfWeek, { status: 'off' });
        renderShiftPlanner();
        return;
    }

    if (mode === 'morning' || mode === 'night' || mode === 'split') {
        const preset = getEmployeeTypicalWorkPreset(emp, dayOfWeek, mode);
        setDraftCellOverride(emp, dateStr, dayOfWeek, {
            status: 'work',
            shift: mode,
            hours: preset.hours || 8,
            time_from: preset.time_from || '',
            time_to: preset.time_to || '',
            time_from_2: preset.time_from_2 || '',
            time_to_2: preset.time_to_2 || ''
        });
        renderShiftPlanner();
        return;
    }

    // mode === 'cycle': Ρεπό -> Πρωί -> Βράδυ -> Σπαστό -> Ρεπό
    const current = resolveOpenCell(emp, dateStr, dayOfWeek, plannerState.draft.overrides);
    const order = ['off', 'morning', 'night', 'split'];
    const curState = current.status === 'off' ? 'off' : (current.shift || 'morning');
    const nextState = order[(order.indexOf(curState) + 1) % order.length];

    if (nextState === 'off') {
        setDraftCellOverride(emp, dateStr, dayOfWeek, { status: 'off' });
    } else {
        const preset = getEmployeeTypicalWorkPreset(emp, dayOfWeek, nextState);
        setDraftCellOverride(emp, dateStr, dayOfWeek, {
            status: 'work',
            shift: nextState,
            hours: current.status === 'work' && current.hours > 0 ? current.hours : (preset.hours || 8),
            time_from: preset.time_from || '',
            time_to: preset.time_to || '',
            time_from_2: preset.time_from_2 || '',
            time_to_2: preset.time_to_2 || ''
        });
    }
    renderShiftPlanner();
};

// Κεντρικό Render του Διαδραστικού Πίνακα Βαρδιών & Ελέγχου Μηνιαίου Στόχου
export const renderShiftPlanner = () => {
    const container = plannerState.containerEl;
    if (!container) return;

    const { year, month } = getActiveYm();
    if (plannerState.year === null || plannerState.month === null) {
        plannerState.year = year;
        plannerState.month = month;
    }

    const employees = readAdminEmployeesFromDom();
    const closedDays = buildClosedDaysMap(year, month, employees);
    const draftMetrics = computeMonthMetrics(year, month, employees, closedDays, plannerState.draft.overrides);
    const savedMetrics = computeMonthMetrics(year, month, employees, closedDays, plannerState.saved.overrides);
    const diffSummary = computeDiffSummary(employees, closedDays, draftMetrics, savedMetrics);

    const includeIka = Boolean(plannerState.draft.include_ika);
    const ikaRate = appState.LABOR_BURDEN_RATE || 1.35;
    const mult = includeIka ? ikaRate : 1;

    const draftMonthDisplayed = draftMetrics.totalMonthNetCost * mult;
    const savedMonthDisplayed = savedMetrics.totalMonthNetCost * mult;
    const draftClosedDisplayed = draftMetrics.totalClosedNetCost * mult;
    const draftPlannedDisplayed = draftMetrics.totalPlannedNetCost * mult;
    const scenarioDelta = draftMonthDisplayed - savedMonthDisplayed;

    const monthlyTarget = parseFloat(plannerState.draft.monthly_target) || 0;
    const targetDiff = monthlyTarget - draftMonthDisplayed; // >= 0 εντός στόχου, < 0 υπέρβαση
    const targetUsagePct = monthlyTarget > 0 ? (draftMonthDisplayed / monthlyTarget) * 100 : 0;
    const clampedBarPct = Math.min(100, Math.max(0, targetUsagePct));

    const monthLabel = `${MONTH_NAMES_GR[month - 1]} ${year}`;
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

    // Διατήρηση οριζόντιου scroll position & focus κατά το re-render
    const prevScrollEl = container.querySelector('#spTableScrollWrapper');
    const prevScrollLeft = prevScrollEl ? prevScrollEl.scrollLeft : 0;
    const wasTargetFocused = document.activeElement && document.activeElement.id === 'spMonthlyTargetInput';
    let prevCursorPos = null;
    if (wasTargetFocused) {
        try { prevCursorPos = document.activeElement.selectionStart; } catch (e) { prevCursorPos = null; }
    }

    const hasAnyDraftOverrides = Object.keys(plannerState.draft.overrides || {}).length > 0;
    const avgDailyTargetBudget = monthlyTarget > 0 ? (monthlyTarget / draftMetrics.daysInMonth) : 0;

    // Χτίσιμο κουμπιών λειτουργίας κλικ (Πινέλα / Επεξεργασία)
    const modeButtons = [
        { id: 'edit', label: '✏️ Επεξεργασία', title: 'Άνοιγμα αναλυτικού παραθύρου κελιού (βάρδια, ώρες, ωράριο)' },
        { id: 'cycle', label: '⚡ Γρήγορη Εναλλαγή', title: '1 κλικ αλλάζει κυκλικά: Ρεπό → Πρωί → Βράδυ → Σπαστό' },
        { id: 'off', label: '🚫 Ρεπό', title: 'Πινέλο: 1 κλικ βάζει Ρεπό' },
        { id: 'morning', label: '☀️ Πρωί', title: 'Πινέλο: 1 κλικ βάζει Πρωινή βάρδια' },
        { id: 'night', label: '🌙 Βράδυ', title: 'Πινέλο: 1 κλικ βάζει Βραδινή βάρδια' },
        { id: 'split', label: '⚡ Σπαστό', title: 'Πινέλο: 1 κλικ βάζει Σπαστή βάρδια' }
    ];

    const modeToolbarHtml = modeButtons.map(btn => {
        const isActive = plannerState.clickMode === btn.id;
        const cls = isActive
            ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
            : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200';
        return `<button type="button" data-sp-mode="${btn.id}" aria-pressed="${isActive ? 'true' : 'false'}" title="${btn.title}" class="sp-mode-btn cursor-pointer select-none touch-manipulation active:scale-95 px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-all whitespace-nowrap ${cls}">${btn.label}</button>`;
    }).join('');

    // Χτίσιμο κεφαλίδας πίνακα (1..daysInMonth)
    const dayHeadersHtml = draftMetrics.days.map(d => {
        const isToday = d.dateStr === todayStr;
        const bgCls = d.isLocked
            ? 'bg-emerald-50/90 text-emerald-900'
            : isToday
            ? 'bg-blue-50 text-primary'
            : d.isWeekend
            ? 'bg-slate-100/90 text-slate-700'
            : 'bg-slate-50 text-slate-700';

        return `
            <th class="px-1 py-2 text-center border-b border-r border-slate-200/80 min-w-[66px] ${bgCls} select-none" title="${d.weekdayFull} ${d.day}/${month}/${year}${d.isLocked ? ' — Κλεισμένο Ταμείο (Προστατευμένο)' : ''}">
                <div class="text-[10px] font-semibold uppercase tracking-wide opacity-75">${d.weekdayShort}</div>
                <div class="text-xs font-bold tabular-nums flex items-center justify-center gap-0.5 mt-0.5">
                    <span>${d.day}</span>
                    ${d.isLocked ? '<span class="text-[10px]" title="Κλεισμένο ταμείο">🔒</span>' : ''}
                </div>
            </th>
        `;
    }).join('');

    // Χτίσιμο γραμμών εργαζομένων
    let employeeRowsHtml = '';
    if (employees.length === 0) {
        employeeRowsHtml = `
            <tr>
                <td colspan="${draftMetrics.daysInMonth + 2}" class="px-6 py-10 text-center text-slate-500 bg-slate-50/50">
                    <div class="text-2xl mb-2">👥</div>
                    <p class="font-semibold text-slate-700">Δεν έχουν καταχωρηθεί εργαζόμενοι ακόμα.</p>
                    <p class="text-xs text-slate-500 mt-1">Προσθέστε το προσωπικό σας στην κάρτα «Προσωπικό (Εβδομάδας)» στο 1ο tab για να εμφανιστεί αυτόματα εδώ.</p>
                </td>
            </tr>
        `;
    } else {
        employeeRowsHtml = employees.map(emp => {
            const safeName = escapeHtml(emp.name);
            const empTotal = draftMetrics.empTotals[emp.name];
            const savedEmpTotal = savedMetrics.empTotals[emp.name];
            const empDisplayedCost = (empTotal?.totalNetCost || 0) * mult;
            const empDelta = empDisplayedCost - ((savedEmpTotal?.totalNetCost || 0) * mult);

            const cellsHtml = draftMetrics.days.map(d => {
                const cell = d.cellsByEmp[emp.name];
                const cellKey = `${d.dateStr}__${emp.name}`;
                const isChangedInDraft = diffSummary.changedCellKeys.has(cellKey);

                if (cell.locked) {
                    if (cell.status === 'work') {
                        const meta = SHIFT_META[cell.shift] || SHIFT_META.morning;
                        const lockedCost = cell.cost * mult;
                        const timeTip = cell.timeRanges && cell.timeRanges.length > 0 ? ` • ${cell.timeRanges.join(', ')}` : '';
                        return `
                            <td class="p-1 border-b border-r border-slate-200/70 bg-emerald-50/35 align-middle text-center">
                                <div class="w-full min-h-[46px] rounded-lg border border-emerald-200/90 bg-emerald-50/80 text-emerald-900 px-1 py-1 flex flex-col items-center justify-center leading-tight cursor-not-allowed opacity-90"
                                     title="🔒 Κλεισμένο ταμείο (${d.day}/${month}): ${meta.label} ${formatHoursCompact(cell.hours)}ω${timeTip} • ${formatCurrency(lockedCost)}">
                                    <span class="text-[10px] font-bold whitespace-nowrap">🔒 ${meta.icon} ${formatHoursCompact(cell.hours)}ω</span>
                                    <span class="text-[9px] font-semibold text-emerald-700 tabular-nums mt-0.5">${formatCompactEuro(lockedCost)}</span>
                                </div>
                            </td>
                        `;
                    }
                    return `
                        <td class="p-1 border-b border-r border-slate-200/70 bg-emerald-50/20 align-middle text-center">
                            <div class="w-full min-h-[46px] rounded-lg border border-dashed border-slate-200 bg-slate-50/60 text-slate-400 px-1 py-1 flex flex-col items-center justify-center leading-tight cursor-not-allowed"
                                 title="🔒 Κλεισμένη ημέρα (${d.day}/${month}): Δεν εργάστηκε">
                                <span class="text-[10px] font-medium">🔒 —</span>
                            </div>
                        </td>
                    `;
                }

                // Ανοιχτό (διαδραστικό) κελί
                const draftRing = isChangedInDraft ? 'ring-2 ring-amber-400 ring-offset-1' : '';
                const savedDot = cell.isOverride && !isChangedInDraft
                    ? '<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-blue-500" title="Προσαρμογή αποθηκευμένου πλάνου"></span>'
                    : (isChangedInDraft ? '<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500" title="Μη αποθηκευμένη δοκιμή"></span>' : '');

                if (cell.status === 'work') {
                    const meta = SHIFT_META[cell.shift] || SHIFT_META.morning;
                    const displayCost = cell.cost * mult;
                    const ranges = [];
                    if (cell.time_from && cell.time_to) ranges.push(`${cell.time_from}-${cell.time_to}`);
                    if (cell.time_from_2 && cell.time_to_2) ranges.push(`${cell.time_from_2}-${cell.time_to_2}`);
                    const tip = `${emp.name} — ${d.weekdayFull} ${d.day}/${month}: ${meta.label} (${formatHoursCompact(cell.hours)}ω${ranges.length ? ' • ' + ranges.join(', ') : ''}) • ${formatCurrency(displayCost)} (Κλικ για αλλαγή, δεξί κλικ για αναλυτική επεξεργασία)`;

                    return `
                        <td class="p-1 border-b border-r border-slate-200/70 ${d.isWeekend ? 'bg-slate-50/60' : 'bg-white'} align-middle text-center">
                            <button type="button"
                                    data-sp-emp="${safeName}"
                                    data-sp-date="${d.dateStr}"
                                    data-sp-dow="${d.dayOfWeek}"
                                    title="${escapeHtml(tip)}"
                                    class="sp-cell-btn relative w-full min-h-[46px] rounded-lg border px-1 py-1 flex flex-col items-center justify-center leading-tight transition-all active:scale-95 ${meta.cellCls} ${draftRing}">
                                ${savedDot}
                                <span class="text-[11px] font-bold whitespace-nowrap tabular-nums">${meta.icon} ${formatHoursCompact(cell.hours)}ω</span>
                                <span class="text-[9px] font-semibold opacity-80 tabular-nums mt-0.5">${formatCompactEuro(displayCost)}</span>
                            </button>
                        </td>
                    `;
                }

                // Ρεπό
                const offTip = `${emp.name} — ${d.weekdayFull} ${d.day}/${month}: Ρεπό (Κλικ για αλλαγή σε βάρδια)`;
                return `
                    <td class="p-1 border-b border-r border-slate-200/70 ${d.isWeekend ? 'bg-slate-50/60' : 'bg-white'} align-middle text-center">
                        <button type="button"
                                data-sp-emp="${safeName}"
                                data-sp-date="${d.dateStr}"
                                data-sp-dow="${d.dayOfWeek}"
                                title="${escapeHtml(offTip)}"
                                class="sp-cell-btn relative w-full min-h-[46px] rounded-lg border border-dashed border-slate-200 bg-slate-50/70 hover:bg-blue-50/70 hover:border-blue-300 text-slate-400 hover:text-blue-700 px-1 py-1 flex flex-col items-center justify-center leading-tight transition-all active:scale-95 ${draftRing}">
                            ${savedDot}
                            <span class="text-[10px] font-semibold">Ρεπό</span>
                        </button>
                    </td>
                `;
            }).join('');

            const empDeltaBadge = Math.abs(empDelta) >= 0.01
                ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded-md tabular-nums ${empDelta < 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}">${empDelta > 0 ? '+' : ''}${formatCurrency(empDelta)}</span>`
                : '';

            return `
                <tr class="hover:bg-slate-50/40 transition-colors">
                    <td class="sticky left-0 z-10 bg-white border-b border-r border-slate-200 px-3 py-2 min-w-[155px] max-w-[190px] shadow-[2px_0_4px_-2px_rgba(15,23,42,0.06)]">
                        <div class="font-bold text-slate-800 text-xs sm:text-sm truncate" title="${safeName}">${safeName}</div>
                        <div class="text-[11px] text-slate-500 tabular-nums mt-0.5">${formatCurrency(emp.hourly_rate)}/ώρα</div>
                    </td>
                    ${cellsHtml}
                    <td class="sticky right-0 z-10 bg-slate-50/95 border-b border-l border-slate-200 px-3 py-2 min-w-[148px] text-right shadow-[-2px_0_4px_-2px_rgba(15,23,42,0.06)] tabular-nums">
                        <div class="text-xs sm:text-sm font-bold text-slate-900">${formatCurrency(empDisplayedCost)}</div>
                        <div class="text-[10px] text-slate-500 mt-0.5">${empTotal.workDays} εργ. • ${empTotal.offDays} ρεπό • ${formatHoursCompact(empTotal.totalHours)}ω</div>
                        ${empDeltaBadge ? `<div class="mt-1">${empDeltaBadge}</div>` : ''}
                    </td>
                </tr>
            `;
        }).join('');
    }

    // Αν υπάρχουν κλεισμένα μεροκάματα από παλαιούς/διαγραμμένους εργαζομένους σε αυτόν τον μήνα, δείχνουμε μια διακριτική σειρά ιστορικού
    const archivedRowHtml = draftMetrics.totalArchivedNetCost > 0 ? (() => {
        const archivedCells = draftMetrics.days.map(d => {
            const c = (d.closedInfo?.archivedCost || 0) * mult;
            if (c > 0) {
                return `<td class="p-1 border-b border-r border-slate-200/70 bg-amber-50/40 text-center text-[10px] font-bold text-amber-800 tabular-nums" title="Ιστορικό κλεισμένου ταμείου: ${escapeHtml((d.closedInfo?.archivedNames || []).join(', '))}">🔒 ${formatCompactEuro(c)}</td>`;
            }
            return `<td class="p-1 border-b border-r border-slate-200/70 bg-slate-50/40 text-center text-[10px] text-slate-300">—</td>`;
        }).join('');
        return `
            <tr class="bg-amber-50/20">
                <td class="sticky left-0 z-10 bg-amber-50/90 border-b border-r border-slate-200 px-3 py-2 text-xs font-semibold text-amber-900">
                    🔒 Ιστορικό (Άλλο Προσωπικό)
                </td>
                ${archivedCells}
                <td class="sticky right-0 z-10 bg-amber-50/95 border-b border-l border-slate-200 px-3 py-2 text-right text-xs font-bold text-amber-900 tabular-nums">
                    ${formatCurrency(draftMetrics.totalArchivedNetCost * mult)}
                </td>
            </tr>
        `;
    })() : '';

    // Footer Συνόλων Ημέρας
    const dailyFooterCellsHtml = draftMetrics.days.map(d => {
        const dayCost = d.dayNetCost * mult;
        const isOverDailyAvg = avgDailyTargetBudget > 0 && dayCost > avgDailyTargetBudget * 1.15;
        const costColor = isOverDailyAvg ? 'text-rose-700' : 'text-slate-900';
        const shiftsTip = `☀️ ${d.morningCount} Πρωί • 🌙 ${d.nightCount} Βράδυ • ⚡ ${d.splitCount} Σπαστό`;

        return `
            <td class="px-1 py-2 text-center border-r border-slate-200/80 ${d.isLocked ? 'bg-emerald-50/60' : 'bg-slate-100/80'} tabular-nums" title="${d.weekdayFull} ${d.day}/${month}: ${formatCurrency(dayCost)} (${d.dayWorkersCount} άτομα, ${formatHoursCompact(d.dayHours)}ω — ${shiftsTip})">
                <div class="text-[11px] font-bold ${costColor}">${formatCompactEuro(dayCost)}</div>
                <div class="text-[9px] text-slate-500 mt-0.5">${d.dayWorkersCount}άτ • ${formatHoursCompact(d.dayHours)}ω</div>
            </td>
        `;
    }).join('');

    // Χρώματα Progress Bar & Στόχου
    let targetStatusText = 'Ορίστε μηνιαίο στόχο (€) για ζωντανό έλεγχο';
    let targetStatusCls = 'text-slate-500';
    let targetValueText = '—';
    let targetValueCls = 'text-slate-400';
    let progressBarCls = 'bg-slate-300';

    if (monthlyTarget > 0) {
        if (targetDiff >= 0) {
            targetValueText = `+${formatCurrency(targetDiff)}`;
            targetValueCls = 'text-emerald-700';
            targetStatusText = `✓ Εντός στόχου (${targetUsagePct.toFixed(1)}% χρησιμοποιημένο)`;
            targetStatusCls = 'text-emerald-700';
            progressBarCls = targetUsagePct >= 90 ? 'bg-amber-500' : 'bg-emerald-500';
        } else {
            targetValueText = `-${formatCurrency(Math.abs(targetDiff))}`;
            targetValueCls = 'text-rose-600';
            targetStatusText = `⚠️ Υπέρβαση στόχου (${targetUsagePct.toFixed(1)}%)`;
            targetStatusCls = 'text-rose-600';
            progressBarCls = 'bg-rose-500';
        }
    }

    // Μπάρα κατάστασης Προσομοίωσης vs Συγχρονισμένο
    const draftBarHtml = diffSummary.isDirty
        ? `
            <div class="rounded-2xl border-2 border-amber-300 bg-amber-50/95 px-4 py-3 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div class="flex items-start sm:items-center gap-2.5 min-w-0">
                    <span class="w-8 h-8 rounded-xl bg-amber-500 text-white flex items-center justify-center text-base flex-shrink-0 shadow-sm">🧪</span>
                    <div class="min-w-0">
                        <p class="text-xs sm:text-sm font-bold text-amber-950">
                            Λειτουργία Προσομοίωσης — Μη αποθηκευμένες αλλαγές
                            ${diffSummary.changedCellsCount > 0 ? `<span class="ml-1 inline-block bg-amber-200/80 text-amber-950 px-2 py-0.5 rounded-full text-[11px] tabular-nums">${diffSummary.changedCellsCount} ${diffSummary.changedCellsCount === 1 ? 'κελί' : 'κελιά'}</span>` : ''}
                        </p>
                        <p class="text-[11px] sm:text-xs text-amber-800 mt-0.5">
                            Οι δοκιμές ΔΕΝ έχουν περάσει ακόμα στο κύριο ημερολόγιο. Πατήστε <b>«OK / Αποθήκευση»</b> για να εφαρμοστούν.
                        </p>
                    </div>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                    <button type="button" id="spDiscardDraftBtn" class="flex-1 md:flex-initial min-h-[40px] px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs sm:text-sm font-semibold transition-colors shadow-sm" ${plannerState.isSaving ? 'disabled' : ''}>
                        ↩️ Ακύρωση / Επαναφορά
                    </button>
                    <button type="button" id="spSavePlanBtn" class="flex-1 md:flex-initial min-h-[40px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-xs sm:text-sm font-bold transition-all shadow-md flex items-center justify-center gap-1.5" ${plannerState.isSaving ? 'disabled' : ''}>
                        <span>${plannerState.isSaving ? '⏳' : '✅'}</span>
                        <span>${plannerState.isSaving ? 'Αποθήκευση...' : 'OK / Αποθήκευση'}</span>
                    </button>
                </div>
            </div>
        `
        : `
            <div class="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2 text-xs sm:text-sm text-emerald-900 font-medium">
                    <span class="w-2.5 h-2.5 rounded-full bg-emerald-500 flex-shrink-0"></span>
                    <span>Συγχρονισμένο με το κύριο ημερολόγιο &amp; τις βάρδιες της αρχικής οθόνης.</span>
                </div>
                <div class="flex items-center gap-2">
                    ${hasAnyDraftOverrides ? `
                        <button type="button" id="spResetMonthToBaseBtn" class="text-xs font-semibold text-slate-600 hover:text-rose-700 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-200 px-3 py-1.5 rounded-xl transition-colors">
                            🧹 Δοκιμή Επαναφοράς στο Βασικό Πρόγραμμα
                        </button>
                    ` : ''}
                </div>
            </div>
        `;

    container.innerHTML = `
        <div class="space-y-5">
            <!-- Header Κάρτας -->
            <div class="rounded-2xl border border-slate-200/80 bg-white shadow-sm p-4 sm:p-6 space-y-5">
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                    <div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <h2 class="text-xl sm:text-2xl font-bold text-slate-900">🗓️ Διαδραστικός Πίνακας Βαρδιών &amp; Μηνιαίου Στόχου</h2>
                            <span class="text-xs font-bold text-primary bg-blue-50 border border-blue-200/80 px-2.5 py-1 rounded-full">${monthLabel}</span>
                        </div>
                        <p class="text-xs sm:text-sm text-slate-500 mt-1">
                            Δοκιμάστε ελεύθερα σενάρια (Ρεπό, Πρωινές, Βραδινές, Σπαστές βάρδιες). Το κύριο ημερολόγιο ενημερώνεται <b>μόνο</b> με «OK / Αποθήκευση».
                        </p>
                    </div>
                    <div class="flex items-center gap-2 self-start lg:self-center">
                        <!-- Toggle Καθαρά vs +35% ΙΚΑ -->
                        <div class="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/80 text-xs font-semibold">
                            <button type="button" id="spModeNetBtn" class="px-3 py-1.5 rounded-lg transition-all ${!includeIka ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">
                                Καθαρά Μεροκάματα
                            </button>
                            <button type="button" id="spModeIkaBtn" class="px-3 py-1.5 rounded-lg transition-all ${includeIka ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}">
                                Με +35% ΙΚΑ
                            </button>
                        </div>
                    </div>
                </div>

                <!-- 4 Ζωντανές Κάρτες KPI -->
                <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 tabular-nums">
                    <!-- 1. Μηνιαίος Στόχος -->
                    <div class="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 flex flex-col justify-between">
                        <label for="spMonthlyTargetInput" class="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2 block">
                            🎯 Μηνιαίος Στόχος Μισθοδοσίας (${includeIka ? 'με +35% ΙΚΑ' : 'Καθαρά'})
                        </label>
                        <div class="flex items-center gap-2">
                            <input type="number" id="spMonthlyTargetInput" inputmode="decimal" min="0" step="50"
                                   value="${monthlyTarget > 0 ? monthlyTarget : ''}"
                                   placeholder="π.χ. 3500"
                                   class="w-full px-3 py-2 text-lg font-bold text-slate-900 bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none tabular-nums">
                            <span class="text-base font-bold text-slate-500">€</span>
                        </div>
                        <p class="text-[11px] text-slate-500 mt-2">
                            ${monthlyTarget > 0 ? `Μ.Ο. στόχου/ημέρα: <b class="text-slate-700">${formatCurrency(avgDailyTargetBudget)}</b>` : 'Ορίστε πλαφόν μήνα σε €'}
                        </p>
                    </div>

                    <!-- 2. Μηνιαίο Σύνολο -->
                    <div class="rounded-2xl border border-blue-200/80 bg-blue-50/60 p-4 flex flex-col justify-between">
                        <div class="flex items-center justify-between gap-1">
                            <span class="text-[11px] font-bold uppercase tracking-wider text-blue-800">💶 Σύνολο Μήνα</span>
                            <span class="text-[10px] font-semibold bg-white/90 text-blue-800 border border-blue-200 px-2 py-0.5 rounded-full">${formatHoursCompact(draftMetrics.totalHours)} ώρες</span>
                        </div>
                        <div class="text-2xl sm:text-3xl font-bold text-slate-900 mt-1">${formatCurrency(draftMonthDisplayed)}</div>
                        <div class="text-[11px] text-slate-600 mt-2 space-y-0.5">
                            <div class="flex justify-between">
                                <span>🔒 Κλεισμένες (${draftMetrics.closedDaysCount}ημ):</span>
                                <b class="text-emerald-700">${formatCurrency(draftClosedDisplayed)}</b>
                            </div>
                            <div class="flex justify-between">
                                <span>🗓️ Πλάνο (${draftMetrics.openDaysCount}ημ):</span>
                                <b class="text-blue-800">${formatCurrency(draftPlannedDisplayed)}</b>
                            </div>
                            <div class="pt-1 border-t border-blue-200/60 text-[10px] text-slate-500">
                                ${includeIka
                                    ? `Χωρίς ΙΚΑ: <b>${formatCurrency(draftMetrics.totalMonthNetCost)}</b>`
                                    : `Με +35% ΙΚΑ: <b>${formatCurrency(draftMetrics.totalMonthNetCost * ikaRate)}</b>`}
                            </div>
                        </div>
                    </div>

                    <!-- 3. Στόχος / Διαφορά -->
                    <div class="rounded-2xl border border-slate-200/80 bg-white p-4 flex flex-col justify-between shadow-sm">
                        <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500">📊 Διαφορά από Στόχο</span>
                        <div class="text-2xl sm:text-3xl font-bold mt-1 ${targetValueCls}">${targetValueText}</div>
                        <div class="mt-2 space-y-1.5">
                            <div class="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200/70">
                                <div class="h-full ${progressBarCls} transition-all duration-300 rounded-full" style="width: ${clampedBarPct}%"></div>
                            </div>
                            <p class="text-[11px] font-semibold ${targetStatusCls}">${targetStatusText}</p>
                        </div>
                    </div>

                    <!-- 4. Επίδραση Σεναρίου -->
                    <div class="rounded-2xl border ${diffSummary.isDirty ? 'border-amber-300 bg-amber-50/50' : 'border-slate-200/80 bg-white'} p-4 flex flex-col justify-between">
                        <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500">⚖️ Διαφορά Σεναρίου</span>
                        <div class="text-2xl sm:text-3xl font-bold mt-1 ${Math.abs(scenarioDelta) < 0.01 ? 'text-slate-700' : (scenarioDelta < 0 ? 'text-emerald-700' : 'text-rose-600')}">
                            ${Math.abs(scenarioDelta) < 0.01 ? '0,00 €' : `${scenarioDelta > 0 ? '+' : ''}${formatCurrency(scenarioDelta)}`}
                        </div>
                        <p class="text-[11px] text-slate-600 mt-2">
                            ${Math.abs(scenarioDelta) < 0.01
                                ? 'Ίδιο κόστος με το αποθηκευμένο πλάνο'
                                : (scenarioDelta < 0
                                    ? `Εξοικονόμηση ${formatCurrency(Math.abs(scenarioDelta))} έναντι αποθηκευμένου`
                                    : `Επιβάρυνση ${formatCurrency(scenarioDelta)} έναντι αποθηκευμένου`)}
                        </p>
                    </div>
                </div>

                <!-- Μπάρα Προσομοίωσης / OK Αποθήκευσης -->
                ${draftBarHtml}

                <!-- Εργαλειοθήκη Κλικ & Υπόμνημα -->
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-xs font-bold text-slate-600 mr-1">Λειτουργία Κλικ:</span>
                        ${modeToolbarHtml}
                    </div>
                    <div class="flex items-center gap-2 flex-wrap text-[11px] text-slate-500">
                        <span class="inline-flex items-center gap-1 bg-emerald-50 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-md font-medium">🔒 Κλεισμένο</span>
                        <span class="inline-flex items-center gap-1 bg-white text-slate-700 border border-slate-200 px-2 py-0.5 rounded-md font-medium"><span class="w-2 h-2 rounded-full bg-blue-500"></span>Αποθηκευμένη αλλαγή</span>
                        <span class="inline-flex items-center gap-1 bg-amber-50 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-md font-medium"><span class="w-2 h-2 rounded-full bg-amber-500"></span>Δοκιμή (μη αποθηκευμένη)</span>
                    </div>
                </div>

                <!-- Μηνιαίος Διαδραστικός Πίνακας (Matrix) -->
                <div id="spTableScrollWrapper" class="overflow-x-auto rounded-2xl border border-slate-200 shadow-inner bg-white">
                    <table class="w-full border-separate border-spacing-0 text-left">
                        <thead>
                            <tr>
                                <th class="sticky left-0 z-20 bg-slate-100 border-b border-r border-slate-200 px-3 py-2.5 text-xs font-bold uppercase tracking-wider text-slate-600 min-w-[155px] shadow-[2px_0_4px_-2px_rgba(15,23,42,0.08)]">
                                    Εργαζόμενος
                                </th>
                                ${dayHeadersHtml}
                                <th class="sticky right-0 z-20 bg-slate-100 border-b border-l border-slate-200 px-3 py-2.5 text-right text-xs font-bold uppercase tracking-wider text-slate-600 min-w-[148px] shadow-[-2px_0_4px_-2px_rgba(15,23,42,0.08)]">
                                    Σύνολο Μήνα
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            ${employeeRowsHtml}
                            ${archivedRowHtml}
                        </tbody>
                        <tfoot>
                            <tr class="font-bold">
                                <td class="sticky left-0 z-10 bg-slate-100 border-t-2 border-r border-slate-300 px-3 py-2.5 text-xs uppercase tracking-wider text-slate-700 shadow-[2px_0_4px_-2px_rgba(15,23,42,0.08)]">
                                    Κόστος Ημέρας
                                </td>
                                ${dailyFooterCellsHtml}
                                <td class="sticky right-0 z-10 bg-slate-900 text-white border-t-2 border-l border-slate-800 px-3 py-2.5 text-right tabular-nums shadow-[-2px_0_4px_-2px_rgba(15,23,42,0.12)]">
                                    <div class="text-sm font-bold">${formatCurrency(draftMonthDisplayed)}</div>
                                    <div class="text-[10px] text-slate-300">${includeIka ? 'Με +35% ΙΚΑ' : 'Καθαρά'} • ${formatHoursCompact(draftMetrics.totalHours)}ω</div>
                                </td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <p class="text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                    <span>💡 Συμβουλή: Κάντε <b>δεξί κλικ</b> (ή Shift+Κλικ) σε οποιοδήποτε ανοιχτό κελί για ακριβείς ώρες &amp; ωράριο ανά πάσα στιγμή.</span>
                    <span>${plannerState.isLoading ? 'Φόρτωση πλάνου...' : `Σύνολο ημερών: ${draftMetrics.daysInMonth} (${draftMetrics.closedDaysCount} κλεισμένες, ${draftMetrics.openDaysCount} ανοιχτές)`}</span>
                </p>
            </div>
        </div>
    `;

    // Επαναφορά scroll & focus του input στόχου
    const newScrollEl = container.querySelector('#spTableScrollWrapper');
    if (newScrollEl && prevScrollLeft > 0) {
        newScrollEl.scrollLeft = prevScrollLeft;
    }
    if (wasTargetFocused) {
        const targetInp = container.querySelector('#spMonthlyTargetInput');
        if (targetInp) {
            targetInp.focus();
            if (prevCursorPos !== null) {
                try { targetInp.setSelectionRange(prevCursorPos, prevCursorPos); } catch (e) {}
            }
        }
    }

    // Διασφάλιση σταθερού Event Delegation στο container (ανεξάρτητο από re-renders & αξιόπιστο σε touch/mobile)
    ensureContainerDelegation(container);
};

// Σταθερό Event Delegation (δένεται μία φορά ανά container)
const delegatedContainers = new WeakSet();

const ensureContainerDelegation = (container) => {
    if (!container || delegatedContainers.has(container)) return;
    delegatedContainers.add(container);

    container.addEventListener('input', (e) => {
        const targetEl = e.target instanceof Element ? e.target : e.target?.parentElement;
        if (!targetEl) return;

        const targetInput = targetEl.closest('#spMonthlyTargetInput');
        if (targetInput && container.contains(targetInput)) {
            const val = parseFloat(targetInput.value);
            plannerState.draft.monthly_target = Number.isFinite(val) && val >= 0 ? val : 0;
            renderShiftPlanner();
        }
    });

    container.addEventListener('click', (e) => {
        const targetEl = e.target instanceof Element ? e.target : e.target?.parentElement;
        if (!targetEl) return;

        const modeBtn = targetEl.closest('.sp-mode-btn[data-sp-mode]');
        if (modeBtn && container.contains(modeBtn)) {
            const nextMode = modeBtn.dataset.spMode || 'edit';
            if (plannerState.clickMode !== nextMode || modeBtn.getAttribute('aria-pressed') !== 'true') {
                plannerState.clickMode = nextMode;
                renderShiftPlanner();
            }
            return;
        }

        const netBtn = targetEl.closest('#spModeNetBtn');
        if (netBtn && container.contains(netBtn)) {
            if (plannerState.draft.include_ika) {
                plannerState.draft.include_ika = false;
                renderShiftPlanner();
            }
            return;
        }

        const ikaBtn = targetEl.closest('#spModeIkaBtn');
        if (ikaBtn && container.contains(ikaBtn)) {
            if (!plannerState.draft.include_ika) {
                plannerState.draft.include_ika = true;
                renderShiftPlanner();
            }
            return;
        }

        const discardBtn = targetEl.closest('#spDiscardDraftBtn');
        if (discardBtn && container.contains(discardBtn)) {
            if (discardBtn.disabled) return;
            discardShiftPlannerDraft();
            showToast('Οι δοκιμές ακυρώθηκαν. Επανήλθε το αποθηκευμένο πλάνο.', 'info');
            return;
        }

        const saveBtn = targetEl.closest('#spSavePlanBtn');
        if (saveBtn && container.contains(saveBtn)) {
            if (saveBtn.disabled) return;
            saveShiftPlanToServer();
            return;
        }

        const resetBtn = targetEl.closest('#spResetMonthToBaseBtn');
        if (resetBtn && container.contains(resetBtn)) {
            plannerState.draft.overrides = {};
            renderShiftPlanner();
            showToast('Έγινε προεπισκόπηση επαναφοράς στο βασικό πρόγραμμα. Πατήστε «OK / Αποθήκευση» για εφαρμογή.', 'info');
            return;
        }

        const cellBtn = targetEl.closest('.sp-cell-btn[data-sp-emp][data-sp-date]');
        if (cellBtn && container.contains(cellBtn)) {
            const empName = cellBtn.dataset.spEmp;
            const dateStr = cellBtn.dataset.spDate;
            const dayOfWeek = parseInt(cellBtn.dataset.spDow, 10);
            const employees = readAdminEmployeesFromDom();
            const emp = employees.find(item => item.name === empName);
            if (!emp) return;
            handleOpenCellClick(emp, dateStr, dayOfWeek, Boolean(e.shiftKey));
        }
    });

    container.addEventListener('contextmenu', (e) => {
        const targetEl = e.target instanceof Element ? e.target : e.target?.parentElement;
        if (!targetEl) return;

        const cellBtn = targetEl.closest('.sp-cell-btn[data-sp-emp][data-sp-date]');
        if (cellBtn && container.contains(cellBtn)) {
            e.preventDefault();
            const empName = cellBtn.dataset.spEmp;
            const dateStr = cellBtn.dataset.spDate;
            const dayOfWeek = parseInt(cellBtn.dataset.spDow, 10);
            const employees = readAdminEmployeesFromDom();
            const emp = employees.find(item => item.name === empName);
            if (!emp) return;
            handleOpenCellClick(emp, dateStr, dayOfWeek, true);
        }
    });
};

export const initShiftPlanner = ({ containerEl, onPlanSaved } = {}) => {
    plannerState.containerEl = containerEl || document.getElementById('shiftPlannerView');
    plannerState.onPlanSaved = typeof onPlanSaved === 'function' ? onPlanSaved : null;
    ensureContainerDelegation(plannerState.containerEl);
    ensureCellEditorModal();
    renderShiftPlanner();
};
