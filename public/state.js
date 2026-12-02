export const appState = {
    currentReportData: null,
    currentReportMeta: null,
    currentMonthlyRecords: [],
    currentEditRecordId: null,
    currentEditRecordDate: null,
    foodCostChart: null,
    foodCostPercentage: 0,
    currentDate: new Date(),
    currentModalExpenses: [],
    currentDashboardExpenses: [],
    currentEditExpenses: [],
    actionModalTarget: null,
    currentDayModalMode: 'closure',
    currentEditRecordWorkedEmployees: [],
    AVERAGE_VAT_RATE: 0.13,
    LABOR_BURDEN_RATE: 1.35,
    MONTHLY_FIXED_COSTS: 0,
    MONTHLY_OWNER_INSURANCE: 0,
    MONTHLY_OVERHEADS: 0,
    currentMonthShiftPlan: {
        year: null,
        month: null,
        monthly_target: 0,
        include_ika: false,
        overrides: {},
        updated_at: null
    }
};
