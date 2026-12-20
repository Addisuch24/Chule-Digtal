const pool = require("../config/db");

async function getDashboardSummary(userId) {
  const [
    customerCountRes,
    totalOrdersRes,
    totalNotesRes,
    pendingFinancialMovementsRes,
    financialSummaryRes,
    customerBalanceSummaryRes,
    orderStatusRes,
    recentOrdersRes,
    recentPaymentsRes,
    unreadNotificationsRes,
    recentActivitiesRes,
    recentOrdersListRes,
    recentNotesListRes,
    myActivityCountRes,
  ] = await Promise.all([
    pool.query(`
      SELECT COUNT(DISTINCT LOWER(TRIM(full_name))) AS total
      FROM customers
    `),
    pool.query(`
      SELECT COUNT(*) AS total
      FROM orders
    `),
    pool.query(`
      SELECT COUNT(*) AS total
      FROM business_notes
    `),
    pool.query(`
      SELECT COUNT(*) AS total
      FROM financial_movements
      WHERE verification_status = 'PENDING'
    `),
    pool.query(`
      SELECT
        COALESCE(
          SUM(
            CASE
              WHEN movement_type = 'DEBIT'
                AND verification_status <> 'REJECTED'
              THEN amount
              ELSE 0
            END
          ),
          0
        ) AS total_debit,
        COALESCE(
          SUM(
            CASE
              WHEN movement_type = 'CREDIT'
                AND verification_status <> 'REJECTED'
              THEN amount
              ELSE 0
            END
          ),
          0
        ) AS total_credit
      FROM financial_movements
    `),
    pool.query(`
      SELECT
        SUM(CASE WHEN balance < 0 THEN 1 ELSE 0 END) AS customers_with_debt,
        SUM(CASE WHEN balance = 0 THEN 1 ELSE 0 END) AS settled_customers,
        SUM(CASE WHEN balance > 0 THEN 1 ELSE 0 END) AS customers_with_credit
      FROM (
        SELECT
          LOWER(TRIM(c.full_name)) AS normalized_name,
          COALESCE(
            SUM(
              CASE
                WHEN fm.movement_type = 'CREDIT'
                  AND fm.verification_status <> 'REJECTED'
                THEN fm.amount
                WHEN fm.movement_type = 'DEBIT'
                  AND fm.verification_status <> 'REJECTED'
                THEN -fm.amount
                ELSE 0
              END
            ),
            0
          ) AS balance
        FROM customers c
        LEFT JOIN financial_movements fm
          ON fm.customer_id = c.id
        GROUP BY LOWER(TRIM(c.full_name))
      ) AS customer_balances
    `),
    pool.query(`
      SELECT order_status, COUNT(*) AS total
      FROM orders
      GROUP BY order_status
    `),
    pool.query(`
      SELECT COUNT(*) AS total
      FROM orders
      WHERE created_at >= NOW() - INTERVAL '7 days'
    `),
    pool.query(`
      SELECT COUNT(*) AS total
      FROM financial_movements
      WHERE movement_type = 'CREDIT'
        AND created_at >= NOW() - INTERVAL '7 days'
    `),
    pool.query(
      `
        SELECT COUNT(*) AS total
        FROM notifications
        WHERE recipient_id = $1
          AND is_read = FALSE
      `,
      [userId]
    ),
    pool.query(`
      SELECT
        a.id,
        a.actor_id,
        fm.full_name AS actor_name,
        a.activity_type,
        a.entity_type,
        a.entity_id,
        a.description,
        a.created_at,
        customer.full_name AS customer_name
      FROM activities a
      JOIN family_members fm
        ON fm.id = a.actor_id
      LEFT JOIN customers customer
        ON a.entity_type = 'CUSTOMER'
        AND a.entity_id = customer.id
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 10
    `),
    pool.query(`
      SELECT
        o.id,
        o.customer_id,
        c.full_name AS customer_name,
        o.title,
        o.order_status,
        o.created_at
      FROM orders o
      LEFT JOIN customers c
        ON c.id = o.customer_id
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT 10
    `),
    pool.query(`
      SELECT
        bn.id,
        bn.note_text,
        bn.created_by,
        fm.full_name AS created_by_name,
        bn.created_at,
        bn.updated_at
      FROM business_notes bn
      JOIN family_members fm
        ON fm.id = bn.created_by
      ORDER BY bn.updated_at DESC, bn.id DESC
      LIMIT 8
    `),
    pool.query(
      `
        SELECT COUNT(*) AS total
        FROM activities
        WHERE actor_id = $1
      `,
      [userId]
    ),
  ]);

  const customerCount = customerCountRes.rows[0] || { total: 0 };
  const totalOrders = totalOrdersRes.rows[0] || { total: 0 };
  const totalNotes = totalNotesRes.rows[0] || { total: 0 };
  const pendingFinancialMovements = pendingFinancialMovementsRes.rows[0] || { total: 0 };
  const financialSummary = financialSummaryRes.rows[0] || { total_debit: 0, total_credit: 0 };
  const customerBalanceSummary = customerBalanceSummaryRes.rows[0] || {};

  const orderStatusBreakdown = {
    PENDING: 0,
    CONFIRMED: 0,
    PROCESSING: 0,
    READY: 0,
    COMPLETED: 0,
    CANCELLED: 0,
  };
  orderStatusRes.rows.forEach((row) => {
    if (row.order_status) {
      orderStatusBreakdown[row.order_status] = Number(row.total);
    }
  });

  const recentOrders = recentOrdersRes.rows[0] || { total: 0 };
  const recentPayments = recentPaymentsRes.rows[0] || { total: 0 };
  const unreadNotifications = unreadNotificationsRes.rows[0] || { total: 0 };
  const myActivityCount = myActivityCountRes.rows[0] || { total: 0 };

  const totalDebit = Number(financialSummary.total_debit || 0);
  const totalCredit = Number(financialSummary.total_credit || 0);
  const netBalance = totalCredit - totalDebit;

  return {
    myActivity: {
      total: Number(myActivityCount.total || 0),
    },
    customers: {
      total: Number(customerCount.total || 0),
      withDebt: Number(customerBalanceSummary.customers_with_debt || 0),
      withBalance:
        Number(customerBalanceSummary.customers_with_debt || 0) +
        Number(customerBalanceSummary.customers_with_credit || 0),
      settled: Number(customerBalanceSummary.settled_customers || 0),
      withCredit: Number(customerBalanceSummary.customers_with_credit || 0),
    },
    orders: {
      total: Number(totalOrders.total || 0),
      recent: Number(recentOrders.total || 0),
      statusBreakdown: orderStatusBreakdown,
    },
    notes: {
      total: Number(totalNotes.total || 0),
    },
    financialMovements: {
      pending: Number(pendingFinancialMovements.total || 0),
      recentPayments: Number(recentPayments.total || 0),
      totalDebit,
      totalCredit,
      balance: netBalance,
    },
    notifications: {
      unread: Number(unreadNotifications.total || 0),
    },
    recentOrders: recentOrdersListRes.rows,
    recentNotes: recentNotesListRes.rows,
    activities: {
      recent: recentActivitiesRes.rows,
      recentOrders: recentOrdersListRes.rows,
      recentNotes: recentNotesListRes.rows,
    },
  };
}

module.exports = {
  getDashboardSummary,
};
