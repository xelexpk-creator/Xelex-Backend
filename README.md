# Xelex order API

Express + MongoDB REST API for the single-product Xelex storefront. The existing TanStack Start app calls this API for price display, checkout, order tracking, and the `/admin` dashboard.

## Local setup

1. Install Node.js 20+ and MongoDB Community or use a MongoDB Atlas URI.
2. Copy `.env.example` to `.env` and replace the example `JWT_SECRET` with a random secret at least 32 characters long. Set your admin email and a password at least 12 characters long. MongoDB defaults to `mongodb://127.0.0.1:27017/xelex_store`; start MongoDB locally or set `MONGODB_URI` in `.env` to your Atlas connection string.
3. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` only if you want to enable Stripe payments. Stripe webhook events required: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `checkout.session.async_payment_failed`, and `charge.refunded`.
4. Install dependencies and start the API:

   ```powershell
   npm install
   npm run dev
   ```

5. In the frontend `.env`, set `VITE_API_BASE_URL=http://localhost:4000/api/v1`. The frontend runs at `http://localhost:3000` by default; set `FRONTEND_URL` to its exact origin.
6. Import `postman/Xelex-Order-API.postman_collection.json` into Postman. Run **Admin → Admin login** first; the collection saves the JWT for the other admin requests.

The first admin account is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD` on first startup only. There is no public admin sign-up endpoint. Do not commit `.env` or use the example admin password outside local development.

The API currently allows cross-origin requests from any origin. CORS does not replace authentication; admin endpoints still require a valid bearer token.

## Defaults

- Original price: Rs 5,499; selling price: Rs 4,999.
- `XELEX500`: Rs 500 fixed discount, capped at 100 orders.
- Standard delivery: Rs 0.
- Cash on delivery and Stripe are initially enabled, with Stripe hidden from customers until a secret key is configured.
- Free shipping starts at Rs 10,000; the store is available by default.

Prices, standard delivery, payment methods, and vouchers can be managed from `/admin`. Product prices and delivery charges are whole PKR amounts. Order totals are calculated by the API; client-provided totals are never trusted.

## Routes

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v1/product/price` | Public | Fetch original and selling price |
| GET | `/api/v1/delivery/charges` | Public | Fetch standard delivery charge |
| GET | `/api/v1/payment-options` | Public | Fetch enabled payment methods |
| POST | `/api/v1/discounts/quote` | Public | Validate a voucher and preview total without using it |
| POST | `/api/v1/orders` | Public | Place a COD or Stripe order using the existing request format |
| POST | `/api/orders` | Public | Place a COD or card order using coupon and structured shipping details |
| POST | `/api/orders/track` | Public | Track an order by order number and customer phone |
| GET | `/api/v1/orders/track/:orderNumber` | Public | Return tracking status without customer personal data |
| POST | `/api/v1/admin/auth/login` | Public, rate-limited | Admin JWT login |
| GET / POST | `/api/v1/admin/vouchers` | Admin | List/create vouchers |
| PATCH | `/api/v1/admin/vouchers/:id` | Admin | Update voucher usage cap, dates, minimum, or active state |
| GET | `/api/v1/admin/orders` | Admin | Paginated order list; optional `status`, `page`, `limit` |
| GET | `/api/admin/orders` | Admin | Paginated order list with populated customer details |
| GET | `/api/admin/orders/:id` | Admin | Get an order with populated customer details |
| GET | `/api/admin/orders/:id/history` | Admin | Read order status history |
| GET | `/api/admin/dashboard/stats` | Admin | Get order/customer totals and realized sales |
| GET | `/api/admin/dashboard/recent-orders` | Admin | Get the latest 10 orders with customer details |
| GET | `/api/admin/dashboard/sales` | Admin | Get daily/monthly realized sales (`period=7days`, `30days`, or `12months`; optional paired `startDate` and `endDate` in `YYYY-MM-DD`) |
| GET | `/api/admin/dashboard/order-summary` | Admin | Get counts for every order status |
| PATCH | `/api/admin/orders/:id/status` | Admin | Update order status and append status history |
| PATCH | `/api/admin/orders/:id/cancel` | Admin | Cancel a placed, confirmed, or packed order with a required `cancellationReason`; records the admin and cancellation time |
| GET | `/api/admin/customers` | Admin | List customers |
| GET | `/api/admin/customers/:id` | Admin | Get a customer by ID |
| PATCH | `/api/v1/admin/orders/:id/status` | Admin | Update order status |
| PUT | `/api/v1/admin/product/price` | Admin | Update original and selling price |
| PUT | `/api/v1/admin/delivery/charges` | Admin | Update standard delivery charge |
| PUT | `/api/v1/admin/payment-options` | Admin | Enable/disable COD and Stripe |
| GET | `/api/store/settings` | Public | Fetch complete storefront pricing, shipping, availability, and payment settings |
| PUT | `/api/admin/store/settings` | Admin | Update complete storefront settings |
| POST | `/api/admin/coupons` | Admin | Create a coupon |
| GET | `/api/admin/coupons` | Admin | List coupons |
| PUT | `/api/admin/coupons/:id` | Admin | Replace coupon settings |
| DELETE | `/api/admin/coupons/:id` | Admin | Delete a coupon |
| POST | `/api/coupons/validate` | Public | Validate a coupon using `code` and `orderAmount` |
| POST | `/api/checkout/calculate` | Public | Calculate checkout subtotal, coupon discount, shipping, and total |
| POST | `/api/payments/create` | Public | Create or reuse a Stripe Checkout payment for an eligible CARD order; body: `{ "orderId": "..." }` |
| GET | `/api/admin/payments` | Admin | Paginated payment list; optional `status`, `page`, `limit` |
| GET | `/api/admin/payments/:id` | Admin | Get payment details with its order summary |
| POST | `/api/payments/webhook` | Stripe signature | Process verified Stripe payment and refund events |
| POST | `/api/v1/webhooks/stripe` | Stripe signature | Process payment completion/failure events |

Voucher quotes do not reserve a use. A use is atomically counted when the order is submitted, so only the configured number of submitted orders can redeem a voucher. Stripe payments are recorded in the `payments` collection and are marked paid only by a webhook with a valid Stripe signature. `POST /api/payments/create` accepts an existing card order ID and derives the amount from that order; repeating the call reuses its active Checkout session. Admin payment listing supports the statuses `PENDING`, `PROCESSING`, `PAID`, `FAILED`, and `REFUNDED`. A verified `charge.refunded` event records a completed refund; cancelling a paid order does not itself claim that a refund occurred. The public tracking endpoint deliberately omits names, phone numbers, addresses, and order totals.

Store settings use whole PKR amounts. `actualPrice` maps to the original product price, `shippingCharges` is waived when the pre-discount item subtotal reaches `freeShippingAbove`, `onlinePaymentEnabled` controls Stripe checkout (which also requires Stripe credentials), and `isAvailable` pauses new orders when false. Configure `FREE_SHIPPING_ABOVE` and `STORE_IS_AVAILABLE` in `.env` for initial settings.

Coupon validation expects `{ "code": "XELEX500", "orderAmount": 5000 }` and returns a validity flag plus discount and final amounts for valid coupons. It does not redeem a coupon or increment `usedCount`. The coupon requests are included in `postman/Xelex-Order-API.postman_collection.json`.

Checkout calculation accepts `quantity`, `city`, `province`, and an optional `couponCode`. It uses current store settings and does not redeem coupons; order submission reserves coupon/voucher usage and cancellation or failed payment releases that usage.

Customers are automatically created or reused by normalized phone number during checkout; no customer registration endpoint is provided. The server migrates customers from existing embedded order records when it starts. Admin order responses populate customer details. Cancelling an order is allowed only while its status is `PLACED`, `CONFIRMED`, or `PACKED`; the required `cancellationReason`, `cancelledAt`, and `cancelledBy` are saved on the order, and a status-history entry is created. The transition is atomic; a repeated or concurrent cancellation is rejected. Paid card orders are marked with `refundStatus: "pending"` for manual refund processing, never as refunded automatically. Coupon/voucher usage is released on cancellation. There is no stock model to release inventory from.

Order status changes are stored in the `orderStatusHistories` collection with `order`, `oldStatus`, `newStatus`, `note`, `updatedBy`, and `createdAt`. Existing embedded history entries are migrated at startup. Use `GET /api/admin/orders/:id/history` to retrieve them in chronological order.

Dashboard sales use one consistent realized-sales rule: include paid orders and COD orders only after they are delivered. The same rule drives `totalSales`, `todaySales`, and the sales report. Date boundaries and daily/monthly buckets use `Asia/Karachi`; date-only custom ranges are inclusive and require both `startDate` and `endDate`. The sales response contains parallel `labels`, `totalSales`, and `totalOrders` arrays, with zero-filled periods.

New orders receive sequential public order numbers such as `XL-1000`, `XL-1001`, and so on. The number grows naturally to five digits after `XL-9999`; existing historical order numbers remain unchanged. The shared counter is stored atomically in MongoDB so concurrent order requests receive distinct numbers.

## Build and tests

```powershell
npm test
npm run build
```
