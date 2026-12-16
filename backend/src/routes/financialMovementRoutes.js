const express = require("express");
const financialMovementController = require(
  "../controllers/financialMovementController"
);
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();
const mutationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.businessMutation);

router.use(authenticateToken);
// Create financial movement
router.post(
  "/",
  mutationLimiter,
  financialMovementController.createFinancialMovement
);

// Get all financial movements
router.get(
  "/",
  financialMovementController.getAllFinancialMovements
);

// Bulk delete financial movements
router.post(
  "/bulk-delete",
  mutationLimiter,
  financialMovementController.deleteFinancialMovements
);
router.delete(
  "/bulk",
  mutationLimiter,
  financialMovementController.deleteFinancialMovements
);

// Update or delete a financial movement
router.patch(
  "/:movementId",
  mutationLimiter,
  financialMovementController.updateFinancialMovement
);
router.delete(
  "/:movementId",
  mutationLimiter,
  financialMovementController.deleteFinancialMovement
);

// Verify financial movement
router.patch(
  "/:movementId/verify",
  mutationLimiter,
  financialMovementController.verifyFinancialMovement
);
// Reject financial movement
router.patch(
  "/:movementId/reject",
  mutationLimiter,
  financialMovementController.rejectFinancialMovement
);
// Record customer payment
router.post(
  "/payments",
  mutationLimiter,
  financialMovementController.createPayment
);
router.get(
  "/customer/:customerId/payments",
  financialMovementController.getCustomerPayments
);
// Get one financial movement
router.get(
  "/:movementId",
  financialMovementController.getFinancialMovementById
);

module.exports = router;
