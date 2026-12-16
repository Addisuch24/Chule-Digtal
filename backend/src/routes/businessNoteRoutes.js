const express = require("express");
const businessNoteController = require("../controllers/businessNoteController");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();
const mutationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.businessMutation);

router.use(authenticateToken);

// Create global business note
router.post("/", mutationLimiter, businessNoteController.createBusinessNote);

// Get all global business notes
router.get("/", businessNoteController.getAllBusinessNotes);

// Bulk delete business notes
router.post("/bulk-delete", mutationLimiter, businessNoteController.deleteBusinessNotes);
router.delete("/bulk", mutationLimiter, businessNoteController.deleteBusinessNotes);

router.patch("/:noteId", mutationLimiter, businessNoteController.updateBusinessNote);
router.delete("/:noteId", mutationLimiter, businessNoteController.deleteBusinessNote);

module.exports = router;
