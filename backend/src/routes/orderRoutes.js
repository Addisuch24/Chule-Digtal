const express = require("express");
const orderController = require("../controllers/orderController");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();
const mutationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.businessMutation);

router.use(authenticateToken);

router.post("/", mutationLimiter, orderController.createOrder);
router.post(
  "/customers/:customerId/orders",
  mutationLimiter,
  orderController.createOrder
);

router.get("/", orderController.getAllOrders);
router.get("/:orderId", orderController.getOrderById);

router.patch("/:orderId", mutationLimiter, orderController.updateOrder);
router.patch("/:orderId/status", mutationLimiter, orderController.updateOrderStatus);
router.patch("/:orderId/verify", mutationLimiter, orderController.verifyOrder);
router.patch("/:orderId/reject", mutationLimiter, orderController.rejectOrder);

// Bulk delete orders
router.post("/bulk-delete", mutationLimiter, orderController.deleteOrders);
router.delete("/bulk", mutationLimiter, orderController.deleteOrders);

router.delete("/:orderId", mutationLimiter, orderController.deleteOrder);

module.exports = router;
