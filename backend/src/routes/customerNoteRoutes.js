const express = require("express");

const customerNoteController = require("../controllers/customerNoteController");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();
const mutationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.businessMutation);

router.use(authenticateToken);

// Create customer note
router.post(
  "/:customerId/notes",
  mutationLimiter,
  customerNoteController.createCustomerNote
);

// Get customer notes
router.get(
  "/:customerId/notes",
  customerNoteController.getCustomerNotes
);

// Bulk delete customer notes
router.post(
  "/:customerId/notes/bulk-delete",
  mutationLimiter,
  customerNoteController.deleteCustomerNotes
);
router.delete(
  "/:customerId/notes/bulk",
  mutationLimiter,
  customerNoteController.deleteCustomerNotes
);

// Delete single customer note
router.delete(
  "/:customerId/notes/:noteId",
  mutationLimiter,
  customerNoteController.deleteCustomerNote
);

module.exports = router;
