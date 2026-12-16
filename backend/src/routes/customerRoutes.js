const express = require("express");

const customerController = require("../controllers/customerController");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();
const mutationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.businessMutation);

router.use(authenticateToken);

// Create customer
router.post("/", mutationLimiter, customerController.createCustomer);

// Get all customers
router.get("/", customerController.getAllCustomers);

// Get customer balance
router.get(
  "/:customerId/balance",
  customerController.getCustomerBalance
);

// Bulk delete customers (support both POST and DELETE)
router.post("/bulk-delete", mutationLimiter, customerController.deleteCustomers);
router.delete("/bulk", mutationLimiter, customerController.deleteCustomers);

// Delete single customer
router.delete("/:customerId", mutationLimiter, customerController.deleteCustomer);

// Update customer
router.put("/:customerId", mutationLimiter, customerController.updateCustomer);
router.patch("/:customerId", mutationLimiter, customerController.updateCustomer);

// Get one customer
router.get(
  "/:customerId",
  customerController.getCustomerById
);

module.exports = router;
