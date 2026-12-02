// Helper για μορφοποίηση νομίσματος
export const formatCurrency = (amount) => {
    return amount.toLocaleString('el-GR', { style: 'currency', currency: 'EUR' });
};

// Helper για μορφοποίηση των time slots (π.χ. [10,11,18,19] -> "10:00-12:00, 18:00-20:00")
export const formatTimeSlots = (slots) => {
    if (!slots || slots.length === 0) return '';
    let ranges = [];
    let sorted = [...slots].sort((a,b)=>a-b);
    let start = sorted[0];
    let prev = start;
    const formatHour = (h) => `${String(h).padStart(2, '0')}:00`;
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] === prev + 1) {
            prev = sorted[i];
        } else {
            ranges.push(`${formatHour(start)}-${formatHour(prev + 1)}`);
            start = sorted[i];
            prev = start;
        }
    }
    ranges.push(`${formatHour(start)}-${formatHour(prev + 1)}`);
    return ranges.join(', ');
};

// Σύστημα Μοντέρνων SaaS Toast Notifications
export const showToast = (message, type = 'success') => {
    let container = document.getElementById('toastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        container.className = 'fixed top-4 right-4 left-4 sm:left-auto sm:w-96 z-[100] flex flex-col gap-2 pointer-events-none';
        document.body.appendChild(container);
    }

    const styles = {
        success: {
            classes: 'bg-emerald-50/95 border-emerald-200 text-emerald-900',
            iconBg: 'bg-emerald-500 text-white',
            icon: '✓'
        },
        error: {
            classes: 'bg-rose-50/95 border-rose-200 text-rose-900',
            iconBg: 'bg-rose-500 text-white',
            icon: '⚠️'
        },
        warning: {
            classes: 'bg-amber-50/95 border-amber-200 text-amber-900',
            iconBg: 'bg-amber-500 text-white',
            icon: '⚠️'
        },
        info: {
            classes: 'bg-blue-50/95 border-blue-200 text-blue-900',
            iconBg: 'bg-blue-600 text-white',
            icon: 'ℹ️'
        }
    };

    const currentStyle = styles[type] || styles.info;

    const toast = document.createElement('div');
    toast.className = `pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-2xl shadow-lg border backdrop-blur-md text-sm font-medium transition-all duration-300 opacity-0 -translate-y-2 cursor-pointer ${currentStyle.classes}`;

    const iconSpan = document.createElement('span');
    iconSpan.className = `w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${currentStyle.iconBg}`;
    iconSpan.textContent = currentStyle.icon;

    const msgSpan = document.createElement('span');
    msgSpan.className = 'flex-1 leading-snug';
    msgSpan.textContent = message;

    toast.appendChild(iconSpan);
    toast.appendChild(msgSpan);
    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.remove('opacity-0', '-translate-y-2');
        toast.classList.add('opacity-100', 'translate-y-0');
    });

    const removeToast = () => {
        toast.classList.remove('opacity-100', 'translate-y-0');
        toast.classList.add('opacity-0', '-translate-y-2');
        setTimeout(() => {
            if (toast.parentNode) toast.remove();
        }, 300);
    };

    const timer = setTimeout(removeToast, 3500);
    toast.addEventListener('click', () => {
        clearTimeout(timer);
        removeToast();
    });
};

// Ασφαλές SaaS Info Modal / Bottom Sheet (αντικαθιστά τα inline onclick="alert(...)")
export const showDetailsModal = (title, contentText) => {
    let modal = document.getElementById('detailsInfoModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'detailsInfoModal';
        modal.className = 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm transition-opacity hidden flex items-end sm:items-center justify-center p-0 sm:p-4 z-[95]';
        modal.innerHTML = `
            <div class="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl max-h-[85dvh] flex flex-col overflow-hidden shadow-2xl border border-slate-200/80">
                <div class="w-12 h-1.5 bg-slate-300 rounded-full mx-auto mt-2.5 mb-1 sm:hidden flex-shrink-0"></div>
                <div class="flex justify-between items-center px-5 pt-3 pb-3 border-b border-slate-100 flex-shrink-0">
                    <h3 id="detailsInfoModalTitle" class="text-base sm:text-lg font-bold text-slate-900"></h3>
                    <button type="button" id="closeDetailsInfoModalIcon" class="text-slate-400 hover:text-rose-500 w-9 h-9 flex items-center justify-center rounded-full hover:bg-slate-100 text-2xl leading-none transition-colors">&times;</button>
                </div>
                <div id="detailsInfoModalBody" class="px-5 py-4 overflow-y-auto text-sm text-slate-700 space-y-1.5 whitespace-pre-line leading-relaxed tabular-nums"></div>
                <div class="px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-100 bg-slate-50/70 flex justify-end flex-shrink-0">
                    <button type="button" id="closeDetailsInfoModalBtn" class="w-full sm:w-auto bg-slate-800 hover:bg-slate-900 text-white font-semibold py-2.5 px-5 rounded-xl text-sm transition-colors shadow-sm">Κλείσιμο</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const closeFn = () => modal.classList.add('hidden');
        modal.querySelector('#closeDetailsInfoModalIcon').addEventListener('click', closeFn);
        modal.querySelector('#closeDetailsInfoModalBtn').addEventListener('click', closeFn);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeFn();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
                closeFn();
            }
        });
    }

    modal.querySelector('#detailsInfoModalTitle').textContent = title;
    modal.querySelector('#detailsInfoModalBody').textContent = contentText;
    modal.classList.remove('hidden');
};

// Κανονικοποίηση ημερομηνίας εγγραφής σε YYYY-MM-DD (τοπική ζώνη ώρας)
export const normalizeRecordDateStr = (dateVal) => {
    if (!dateVal) return '';
    if (typeof dateVal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateVal.trim())) {
        return dateVal.trim();
    }
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) {
        return typeof dateVal === 'string' ? dateVal.substring(0, 10) : '';
    }
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// Ενιαίος Υπολογισμός Μετρικών «Μήνα μέχρι στιγμής» (Single Source of Truth για Dashboard & Μηνιαία Αναφορά)
export const computeMonthToDateMetrics = ({
    year,
    month, // 1-12
    records = [],
    reportData = null,
    wageMap = {},
    vatRate = 0.13,
    laborBurdenRate = 1.35,
    monthlyOverheads = 0,
    monthlyOwnerInsurance = 0,
    now = new Date()
} = {}) => {
    const safeYear = Number(year) || now.getFullYear();
    const safeMonth = Number(month) || (now.getMonth() + 1);
    const daysInMonth = new Date(safeYear, safeMonth, 0).getDate() || 30;
    const safeVatRate = Number.isFinite(Number(vatRate)) && Number(vatRate) >= 0 ? Number(vatRate) : 0.13;
    const safeLaborBurdenRate = Number.isFinite(Number(laborBurdenRate)) && Number(laborBurdenRate) >= 1 ? Number(laborBurdenRate) : 1.35;
    const ikaRate = Math.round(Math.max(0, safeLaborBurdenRate - 1) * 10000) / 10000;

    const safeRecords = Array.isArray(records) ? records : [];
    const hasRecords = safeRecords.length > 0;
    const isClosedMonth = Boolean(reportData && reportData.fixed_costs !== undefined && reportData.fixed_costs !== null);
    const hasDetailedBreakdown = hasRecords;

    let sumGrossRev = 0;
    let sumPosRev = 0;
    let sumCashRev = 0;
    let sumDailyExpenses = 0;
    let agathoCost = 0;
    let ylikaCost = 0;
    let billsCost = 0;
    let payrollNet = 0;

    const uniqueRecordedDates = new Set();
    const revenueDates = new Set();
    const workedByDate = {};
    let maxRecordedDay = 0;

    safeRecords.forEach(record => {
        const recRev = parseFloat(record.daily_revenue) || 0;
        const recPos = parseFloat(record.pos_revenue) || 0;
        const recCash = parseFloat(record.cash_revenue) || 0;
        const recExp = parseFloat(record.total_expenses) || 0;

        sumGrossRev += recRev;
        sumPosRev += recPos;
        sumCashRev += recCash;
        sumDailyExpenses += recExp;

        const dateStr = normalizeRecordDateStr(record.date) || String(record.date || '');
        if (dateStr) {
            uniqueRecordedDates.add(dateStr);
            if (recRev > 0) revenueDates.add(dateStr);
            if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
                const dayNum = parseInt(dateStr.slice(8, 10), 10);
                if (dayNum > maxRecordedDay && dayNum <= daysInMonth) {
                    maxRecordedDay = dayNum;
                }
            }
        }

        // Διαχωρισμός Εξόδων: Υλικά (Αγαθά + Αναλώσιμα/Υλικά) vs Λογαριασμοί (Ρεύμα, Νερό, Internet κ.λπ.)
        let expensesList = [];
        try {
            expensesList = typeof record.detailed_expenses === 'string'
                ? JSON.parse(record.detailed_expenses)
                : (record.detailed_expenses || []);
        } catch (e) {
            expensesList = [];
        }

        if (Array.isArray(expensesList) && expensesList.length > 0) {
            expensesList.forEach(exp => {
                const amt = parseFloat(exp?.amount) || 0;
                const cat = exp?.category;
                if (cat === 'agatho' || cat === 'materials') {
                    agathoCost += amt;
                } else if (cat === 'ylika') {
                    ylikaCost += amt;
                } else {
                    billsCost += amt;
                }
            });
        } else if (recExp > 0 || (parseFloat(record.food_cost_percentage) || 0) > 0) {
            const fc = parseFloat(record.food_cost_percentage) || 0;
            const recNetRev = recRev / (1 + safeVatRate);
            const estMaterials = fc > 0
                ? (recExp > 0 ? Math.min(recExp, (fc * recNetRev) / 100) : ((fc * recNetRev) / 100))
                : 0;
            agathoCost += estMaterials;
            if (recExp > estMaterials) {
                billsCost += (recExp - estMaterials);
            }
        }

        // Υπολογισμός πραγματικών μεροκάματων από worked_employees
        const dateKey = dateStr || '__unknown__';
        if (!workedByDate[dateKey]) workedByDate[dateKey] = new Set();
        let worked = [];
        try {
            worked = typeof record.worked_employees === 'string'
                ? JSON.parse(record.worked_employees)
                : (record.worked_employees || []);
        } catch (e) {
            worked = [];
        }
        if (Array.isArray(worked)) {
            worked.forEach(emp => {
                const empId = typeof emp === 'string' ? emp : emp?.staff_id;
                const wage = typeof emp === 'string' ? (wageMap[emp] || 0) : (parseFloat(emp?.total_cost) || 0);
                if (typeof emp === 'object' && emp !== null) {
                    payrollNet += wage;
                    if (empId) workedByDate[dateKey].add(empId);
                } else if (empId && !workedByDate[dateKey].has(empId)) {
                    payrollNet += wage;
                    workedByDate[dateKey].add(empId);
                }
            });
        }
    });

    const grossRevenue = (reportData && reportData.total_revenue !== undefined && reportData.total_revenue !== null)
        ? (parseFloat(reportData.total_revenue) || 0)
        : sumGrossRev;
    const dailyExpensesTotal = (reportData && reportData.total_expenses !== undefined && reportData.total_expenses !== null)
        ? (parseFloat(reportData.total_expenses) || 0)
        : sumDailyExpenses;

    const netRevenue = grossRevenue / (1 + safeVatRate);
    const salesVat = grossRevenue - netRevenue;
    const netExpenses = dailyExpensesTotal / (1 + safeVatRate);
    const expensesVat = dailyExpensesTotal - netExpenses;
    const vatProvision = Math.max(0, salesVat - expensesVat);

    const materialsCost = agathoCost + ylikaCost;
    const foodCostPct = netRevenue > 0 ? (materialsCost / netRevenue) * 100 : 0;

    const payrollIka = payrollNet * ikaRate;
    const payrollTotalWithIka = payrollNet + payrollIka;

    // Σταθερά Μηνιαία Πάγια (100%) vs Ημερολογιακά Αναλογικά Πάγια μέχρι στιγμής
    const fixedOverheads = parseFloat(monthlyOverheads) || 0;
    const ownerInsurance = parseFloat(monthlyOwnerInsurance) || 0;
    const settingsFixedTotal = fixedOverheads + ownerInsurance;
    const monthlyFixedTotal = isClosedMonth ? (parseFloat(reportData.fixed_costs) || 0) : settingsFixedTotal;
    const dailyBurnRate = daysInMonth > 0 ? (monthlyFixedTotal / daysInMonth) : 0;

    let elapsedCalendarDays = 0;
    let fixedDaysMode = 'empty'; // 'closed' | 'empty' | 'current' | 'past' | 'future'

    if (isClosedMonth) {
        elapsedCalendarDays = daysInMonth;
        fixedDaysMode = 'closed';
    } else if (!hasRecords) {
        // Άδειος μήνας: 0 ημέρες και 0 € αναλογικά πάγια (ποτέ τυχαία χρέωση 1 ημέρας)
        elapsedCalendarDays = 0;
        fixedDaysMode = 'empty';
    } else {
        const curYear = now.getFullYear();
        const curMonth = now.getMonth() + 1;
        if (safeYear === curYear && safeMonth === curMonth) {
            elapsedCalendarDays = Math.min(daysInMonth, now.getDate());
            fixedDaysMode = 'current';
        } else if (safeYear < curYear || (safeYear === curYear && safeMonth < curMonth)) {
            elapsedCalendarDays = daysInMonth;
            fixedDaysMode = 'past';
        } else {
            elapsedCalendarDays = maxRecordedDay > 0 ? Math.min(daysInMonth, maxRecordedDay) : 0;
            fixedDaysMode = 'future';
        }
    }

    const proRataFixedCosts = isClosedMonth ? monthlyFixedTotal : (dailyBurnRate * elapsedCalendarDays);

    // Συνολικά Έξοδα / Κόστος Λειτουργίας μέχρι στιγμής & Καθαρό Αποτέλεσμα
    const totalOperatingCostsBeforeIka = dailyExpensesTotal + payrollNet + proRataFixedCosts;
    const totalOperatingCostsWithIka = totalOperatingCostsBeforeIka + payrollIka;

    const netProfitBeforeIka = isClosedMonth
        ? (parseFloat(reportData.net_profit) || 0)
        : (netRevenue - totalOperatingCostsBeforeIka);
    const netProfitAfterIka = netProfitBeforeIka - payrollIka;

    // Ημέρες καταγραφής για Μέσο Ημερήσιο Τζίρο & Πρόβλεψη Τέλους Μήνα
    const recordedDaysWithRevenue = revenueDates.size;
    const uniqueRecordedDays = uniqueRecordedDates.size;
    const tradingDays = recordedDaysWithRevenue > 0 ? recordedDaysWithRevenue : uniqueRecordedDays;
    const averageDailyRevenue = tradingDays > 0
        ? (grossRevenue / tradingDays)
        : (isClosedMonth && daysInMonth > 0 ? (grossRevenue / daysInMonth) : 0);

    let forecastProfit = 0;
    if (isClosedMonth) {
        forecastProfit = netProfitBeforeIka;
    } else if (hasRecords && tradingDays > 0) {
        const avgDailyNetRev = netRevenue / tradingDays;
        const avgDailyVarCost = (dailyExpensesTotal + payrollNet) / tradingDays;
        forecastProfit = (avgDailyNetRev * daysInMonth) - (avgDailyVarCost * daysInMonth) - monthlyFixedTotal;
    }

    return {
        year: safeYear,
        month: safeMonth,
        daysInMonth,
        hasRecords,
        isClosedMonth,
        hasDetailedBreakdown,
        // Τζίρος
        grossRevenue,
        netRevenue,
        salesVat,
        posRevenue: sumPosRev,
        cashRevenue: sumCashRev,
        vatRate: safeVatRate,
        // Έξοδα (Υλικά & Λογαριασμοί)
        dailyExpensesTotal,
        agathoCost,
        ylikaCost,
        materialsCost,
        billsCost,
        foodCostPct,
        netExpenses,
        expensesVat,
        vatProvision,
        // Προσωπικό
        payrollNet,
        payrollIka,
        payrollTotalWithIka,
        ikaRate,
        // Πάγια
        fixedOverheads,
        ownerInsurance,
        monthlyFixedTotal,
        dailyBurnRate,
        elapsedCalendarDays,
        fixedDaysMode,
        proRataFixedCosts,
        // Σύνολα Κόστους & Καθαρό Αποτέλεσμα
        totalOperatingCostsBeforeIka,
        totalOperatingCostsWithIka,
        netProfitBeforeIka,
        netProfitAfterIka,
        // Στατιστικά & Πρόβλεψη
        recordedDaysWithRevenue,
        uniqueRecordedDays,
        tradingDays,
        averageDailyRevenue,
        forecastProfit
    };
};
