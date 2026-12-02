const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('localhost') 
    ? false 
    : { rejectUnauthorized: false }, // Τοπικά κλειστό, στο Render (ή άλλους server) ανοιχτό
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle PostgreSQL client:', err.message);
});

const initDB = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        store_id INTEGER DEFAULT 1,
        reset_token VARCHAR(255),
        reset_token_expiry TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS dashboard_daily_records (
        id SERIAL PRIMARY KEY,
        date DATE NOT NULL,
        daily_revenue DECIMAL(10, 2) NOT NULL,
        total_expenses DECIMAL(10, 2) NOT NULL,
        food_cost_percentage DECIMAL(5, 2) NOT NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS dashboard_expenses (
        id SERIAL PRIMARY KEY,
        date DATE NOT NULL,
        category VARCHAR(255) NOT NULL,
        amount DECIMAL(10, 2) NOT NULL,
        description TEXT
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS dashboard_employees (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        daily_wage DECIMAL(10, 2) NOT NULL,
        hourly_rate DECIMAL(10, 2) DEFAULT 0,
        default_hours DECIMAL(5, 2) DEFAULT 8,
        days_per_week INTEGER NOT NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS monthly_summaries (
        id SERIAL PRIMARY KEY,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        total_revenue DECIMAL(10, 2) NOT NULL,
        total_expenses DECIMAL(10, 2) NOT NULL,
        fixed_costs DECIMAL(10, 2) DEFAULT 0,
        net_profit DECIMAL(10, 2) NOT NULL,
        UNIQUE (month, year)
      );
    `);

    // Ασφαλής προσθήκη της νέας στήλης σε περίπτωση που ο πίνακας υπήρχε ήδη από πριν
    await pool.query(`ALTER TABLE monthly_summaries ADD COLUMN IF NOT EXISTS fixed_costs DECIMAL(10, 2) DEFAULT 0;`);
    
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_pin VARCHAR(255);`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_reset_token VARCHAR(255);`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_reset_token_expiry TIMESTAMP;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS fixed_overheads DECIMAL(10, 2) DEFAULT 0;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS owner_insurance DECIMAL(10, 2) DEFAULT 0;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS vat_rate DECIMAL(5, 2) DEFAULT 13;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMP DEFAULT NULL;`);
    
    await pool.query(`ALTER TABLE dashboard_daily_records ADD COLUMN IF NOT EXISTS worked_employees JSONB DEFAULT '[]'::jsonb;`);
    await pool.query(`ALTER TABLE dashboard_daily_records ADD COLUMN IF NOT EXISTS detailed_expenses JSONB DEFAULT '[]'::jsonb;`);
    await pool.query(`ALTER TABLE dashboard_daily_records ADD COLUMN IF NOT EXISTS cash_revenue DECIMAL(10, 2) DEFAULT 0;`);
    await pool.query(`ALTER TABLE dashboard_daily_records ADD COLUMN IF NOT EXISTS pos_revenue DECIMAL(10, 2) DEFAULT 0;`);
    await pool.query(`ALTER TABLE dashboard_daily_records ADD COLUMN IF NOT EXISTS cashier_name VARCHAR(255);`);

    // Ευέλικτο Ωρομίσθιο: Προσθήκη στηλών για hourly rate και default hours
    await pool.query(`ALTER TABLE dashboard_employees ADD COLUMN IF NOT EXISTS hourly_rate DECIMAL(10, 2) DEFAULT 0;`);
    await pool.query(`ALTER TABLE dashboard_employees ADD COLUMN IF NOT EXISTS default_hours DECIMAL(5, 2) DEFAULT 8;`);
    await pool.query(`ALTER TABLE dashboard_employees ADD COLUMN IF NOT EXISTS schedule JSONB DEFAULT '{}'::jsonb;`);

    // Multi-tenancy: Προσθήκη store_id στους πίνακες
    await pool.query(`ALTER TABLE dashboard_daily_records ADD COLUMN IF NOT EXISTS store_id INTEGER DEFAULT 1;`);
    await pool.query(`ALTER TABLE dashboard_expenses ADD COLUMN IF NOT EXISTS store_id INTEGER DEFAULT 1;`);
    await pool.query(`ALTER TABLE dashboard_employees ADD COLUMN IF NOT EXISTS store_id INTEGER DEFAULT 1;`);
    await pool.query(`ALTER TABLE monthly_summaries ADD COLUMN IF NOT EXISTS store_id INTEGER DEFAULT 1;`);

    // Πρόβλεψη σε περίπτωση που χρησιμοποιείται ή υπάρχει παλιός πίνακας με το όνομα dashboard_staff
    await pool.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'dashboard_staff') THEN
          ALTER TABLE dashboard_staff ADD COLUMN IF NOT EXISTS store_id INTEGER DEFAULT 1;
          ALTER TABLE dashboard_staff ADD COLUMN IF NOT EXISTS hourly_rate DECIMAL(10, 2) DEFAULT 0;
          ALTER TABLE dashboard_staff ADD COLUMN IF NOT EXISTS default_hours DECIMAL(5, 2) DEFAULT 8;
        END IF;
      END $$;
    `);

    await pool.query(`ALTER TABLE monthly_summaries DROP CONSTRAINT IF EXISTS monthly_summaries_month_year_key;`);
    await pool.query(`ALTER TABLE monthly_summaries DROP CONSTRAINT IF EXISTS monthly_summaries_store_month_year_key;`);
    await pool.query(`ALTER TABLE monthly_summaries ADD CONSTRAINT monthly_summaries_store_month_year_key UNIQUE (store_id, month, year);`);

    // Πίνακας ασφαλούς αποθήκευσης hashed tokens επαναφοράς κωδικού (SHA-256)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash VARCHAR(255) NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_hash ON password_reset_tokens(token_hash);`);

    // Ατομικό Sequence για μοναδικό store_id ανά νέο κατάστημα (εξάλειψη race condition στο /api/register)
    await pool.query(`CREATE SEQUENCE IF NOT EXISTS users_store_id_seq START WITH 1;`);
    await pool.query(`
      SELECT setval(
        'users_store_id_seq',
        COALESCE((SELECT MAX(store_id) FROM users), 1),
        (SELECT MAX(store_id) IS NOT NULL FROM users)
      );
    `);

    // Πίνακας Μηνιαίου Πλάνου Βαρδιών & Στόχου Μισθοδοσίας (αποθηκεύει overrides ανά ημερομηνία χωρίς να αλλοιώνει βασικό πρόγραμμα ή κλεισμένα ταμεία)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS monthly_shift_plans (
        id SERIAL PRIMARY KEY,
        store_id INTEGER NOT NULL DEFAULT 1,
        year INTEGER NOT NULL,
        month INTEGER NOT NULL,
        monthly_target DECIMAL(10, 2) DEFAULT 0,
        include_ika BOOLEAN DEFAULT FALSE,
        overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (store_id, year, month)
      );
    `);
    await pool.query(`ALTER TABLE monthly_shift_plans ADD COLUMN IF NOT EXISTS include_ika BOOLEAN DEFAULT FALSE;`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_monthly_shift_plans_store_ym ON monthly_shift_plans(store_id, year, month);`);

    console.log('Database tables initialized successfully');
  } catch (error) {
    console.error('Error initializing database tables:', error);
    throw error;
  }
};

module.exports = {
  query: (text, params) => pool.query(text, params),
  getClient: () => pool.connect(),
  initDB,
};
