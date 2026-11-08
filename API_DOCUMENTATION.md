# Xelex Order API documentation

This document describes routes currently mounted by the backend. Examples use `http://localhost:4000`; change the host and port to match the deployment. The legacy `/api/v1` routes are retained for compatibility.

## Conventions

- Send JSON requests with `Content-Type: application/json`.
- Admin routes require an `Authorization` header whose value is `Bearer` followed by a valid admin JWT. Obtain the JWT from the admin login route. Missing, invalid, and expired tokens return `401`.
- Public routes do not require a bearer token. Stripe webhooks are public HTTP endpoints but require a valid `Stripe-Signature` header.
- CORS allows requests from any origin. Admin endpoints still require a valid bearer token; CORS is not authentication.
- Money values are whole PKR amounts unless stated otherwise.
- Responses and error shapes follow the current route implementation. In particular, some legacy routes return raw objects while newer routes wrap data in `{ "success": true, "data": ... }`.
- Unhandled server errors return `500` with `{ "error": "An unexpected server error occurred." }`. Unknown API paths return `404` with `{ "error": "API route not found." }`. Duplicate-key conflicts return `409`.

Common error examples:

```json
{ "error": "Admin authentication required." }
```

```json
{ "error": "Order not found." }
```

```json
{ "error": "An unexpected server error occurred." }
```

## Admin authentication

### `POST http://localhost:4000/api/v1/admin/auth/login`

Authenticates an administrator and returns a JWT. Public; rate-limited to 10 attempts per 15 minutes.

**Headers:** `Content-Type: application/json`

**Body**

```json
{
  "email": "admin@example.com",
  "password": "your-admin-password"
}
```

Email must be valid and password must not be empty.

**Success — 200**

```json
{
  "token": "<jwt>",
  "email": "admin@example.com"
}
```

**Errors:** `400` invalid body; `401` incorrect email or password; `429` login rate limit exceeded; `500` unexpected server error.

For protected routes, set the `Authorization` header to `Bearer` followed by the returned token.

## Health

### `GET http://localhost:4000/api/v1/health`

Public liveness response. No body or query parameters required.

**Success — 200**

```json
{ "status": "ok" }
```

## Store settings

### `GET http://localhost:4000/api/store/settings`

Returns the current public store prices, shipping settings, payment options, and availability.

**Headers:** none.

**Success — 200**

```json
{
  "actualPrice": 5499,
  "sellingPrice": 4999,
  "shippingCharges": 200,
  "freeShippingAbove": 10000,
  "codEnabled": true,
  "onlinePaymentEnabled": true,
  "isAvailable": true
}
```

### `PUT http://localhost:4000/api/admin/store/settings`

Replaces the public store settings. Admin authentication required.

**Headers:** an `Authorization` header with `Bearer` followed by the admin JWT; `Content-Type: application/json`.

**Body**

```json
{
  "actualPrice": 5499,
  "sellingPrice": 4999,
  "shippingCharges": 200,
  "freeShippingAbove": 10000,
  "codEnabled": true,
  "onlinePaymentEnabled": true,
  "isAvailable": true
}
```

All fields are required. Prices must be positive whole numbers; shipping and threshold must be non-negative whole numbers; flags must be booleans; `actualPrice` must be at least `sellingPrice`.

**Success — 200:** same shape as the GET response.

**Errors:** `400` invalid settings; `401` unauthorized; `500` unexpected server error.

The same store settings handlers are also mounted for compatibility at `GET http://localhost:4000/api/v1/store/settings` and `PUT http://localhost:4000/api/v1/admin/store/settings`.

## Legacy product, delivery, and payment settings

These compatibility routes remain available under `/api/v1`. The newer combined store-settings API is documented above.

### `GET http://localhost:4000/api/v1/product/price`

Public. Returns `{ "originalPrice": 5499, "sellingPrice": 4999, "currency": "PKR" }`. No request body or query parameters.

### `PUT http://localhost:4000/api/v1/admin/product/price`

Admin. Headers: bearer token and JSON content type.

**Body**

```json
{ "originalPrice": 5499, "sellingPrice": 4999 }
```

Both values must be positive whole numbers, and original price must not be lower than selling price. **Success — 200:** same shape as the GET response. **Errors:** `400` invalid prices; `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/v1/delivery/charges`

Public. Returns `{ "deliveryCharge": 200, "currency": "PKR" }`. No request body or query parameters.

### `PUT http://localhost:4000/api/v1/admin/delivery/charges`

Admin. Headers: bearer token and JSON content type. Body: `{ "deliveryCharge": 200 }`; value must be a non-negative whole number.

**Success — 200:** `{ "deliveryCharge": 200, "currency": "PKR" }`.

**Errors:** `400` invalid delivery charge; `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/v1/payment-options`

Public. Returns available methods with their current enablement:

```json
{
  "methods": [
    { "id": "cod", "enabled": true },
    { "id": "stripe", "enabled": true }
  ]
}
```

Stripe is reported enabled only when the setting is on and Stripe credentials are configured.

### `PUT http://localhost:4000/api/v1/admin/payment-options`

Admin. Headers: bearer token and JSON content type. Body:

```json
{ "codEnabled": true, "stripeEnabled": true }
```

Both fields are required booleans. **Success — 200:** same shape as GET payment options. **Errors:** `400` invalid/missing booleans; `401` unauthorized; `503` Stripe is requested but not configured; `500` unexpected server error.

## Legacy vouchers

These are separate from the newer coupon module. Voucher codes and fields use the legacy lowercase vocabulary.

### `GET http://localhost:4000/api/v1/admin/vouchers`

Lists vouchers newest first. Admin authentication required.

**Success — 200:** `{ "items": [<voucher document>] }`.

**Errors:** `401` unauthorized; `500` unexpected server error.

### `POST http://localhost:4000/api/v1/admin/vouchers`

Creates a voucher. Admin authentication required. Headers: bearer token and JSON content type.

**Body**

```json
{
  "code": "WELCOME",
  "type": "fixed",
  "amount": 500,
  "maxUses": 100,
  "minimumOrderAmount": 3000,
  "startsAt": null,
  "expiresAt": null,
  "active": true
}
```

Code is 3–32 letters/digits/underscore/hyphen; type is `fixed` or `percentage`; amount and maxUses are positive whole numbers; percentage amount cannot exceed 100; minimum order is a non-negative whole number; dates are nullable/coercible dates and expiry must follow start; active is boolean. `minimumOrderAmount` defaults to 0, dates to null, active to true, and `usedCount` is initialized to zero.

**Success — 201:** created voucher document.

**Errors:** `400` invalid voucher; `401` unauthorized; `409` duplicate code; `500` unexpected server error.

### `PATCH http://localhost:4000/api/v1/admin/vouchers/:id`

Updates voucher usage cap, minimum order amount, dates, and/or active flag. Admin authentication required; `:id` is the MongoDB voucher ID. Headers: bearer token and JSON content type.

**Body** (one or more fields required)

```json
{ "maxUses": 100, "minimumOrderAmount": 3000, "startsAt": null, "expiresAt": null, "active": true }
```

`maxUses` must be a positive whole number; `minimumOrderAmount` a non-negative whole number; dates nullable/coercible dates; active a boolean. **Success — 200:** updated voucher document.

**Errors:** `400` empty/invalid update or invalid ID; `401` unauthorized; `404` voucher not found; `500` unexpected server error.

### `POST http://localhost:4000/api/v1/discounts/quote`

Validates a voucher and previews the price without incrementing its use count. Public.

**Headers:** `Content-Type: application/json`

**Body**

```json
{ "code": "WELCOME", "quantity": 1 }
```

Code is required, non-empty and at most 32 characters. Quantity is an integer from 1 to 20 and defaults to 1.

**Success — 200**

```json
{
  "unitPrice": 4999,
  "quantity": 1,
  "subtotal": 4999,
  "voucherDiscount": 500,
  "deliveryCharge": 200,
  "total": 4699,
  "voucherCode": "WELCOME",
  "remainingUses": 99
}
```

Discounts do not exceed the subtotal. Shipping is waived at the configured free-shipping threshold.

**Errors:** `400` invalid input, unknown/inactive/expired voucher, exhausted voucher, or unmet minimum; `500` unexpected server error.

## Coupons

### `POST http://localhost:4000/api/admin/coupons`

Creates a coupon. Admin authentication required.

**Headers:** bearer token and JSON content type.

**Body**

```json
{
  "code": "XELEX500",
  "discountType": "FIXED",
  "discountValue": 500,
  "minOrderAmount": 3000,
  "maxDiscount": 1000,
  "usageLimit": 100,
  "usedCount": 0,
  "startDate": null,
  "expiryDate": null,
  "isActive": true
}
```

`code` is 3–32 letters, digits, underscores, or hyphens and is stored uppercase. `discountType` is `FIXED` or `PERCENTAGE`; `discountValue` is a positive whole number (percentage at most 100); minimum and maximum discount are non-negative whole numbers; usage limit is positive; used count is non-negative; dates are nullable/coercible dates and expiry must follow start; active is boolean. `usedCount` defaults to 0, dates to null, and active to true if omitted.

**Success — 201:** created coupon document, including its `_id` and timestamps.

**Errors:** `400` invalid coupon; `401` unauthorized; `409` duplicate coupon code; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/coupons`

Lists coupons, newest first. Admin authentication required.

**Success — 200**

```json
{ "items": [{ "_id": "<couponId>", "code": "XELEX500", "discountType": "FIXED", "discountValue": 500, "minOrderAmount": 3000, "maxDiscount": 1000, "usageLimit": 100, "usedCount": 0, "startDate": null, "expiryDate": null, "isActive": true }] }
```

**Errors:** `401` unauthorized; `500` unexpected server error.

### `PUT http://localhost:4000/api/admin/coupons/:id`

Replaces coupon settings. `:id` is the MongoDB coupon ID. Admin authentication required. Headers: bearer token and JSON content type.

**Body:** same fields and validations as coupon creation (including `usedCount`).

**Success — 200:** updated coupon document.

**Errors:** `400` invalid body or ID; `401` unauthorized; `404` coupon not found; `409` duplicate code; `500` unexpected server error.

### `DELETE http://localhost:4000/api/admin/coupons/:id`

Deletes a coupon. Admin authentication required. `:id` is the MongoDB coupon ID.

**Success — 200**

```json
{ "message": "Coupon deleted." }
```

**Errors:** `400` invalid ID; `401` unauthorized; `404` coupon not found; `500` unexpected server error.

### `POST http://localhost:4000/api/coupons/validate`

Checks coupon eligibility and previews its discount without reserving or incrementing a use. Public.

**Headers:** `Content-Type: application/json`

**Body**

```json
{ "code": "XELEX500", "orderAmount": 5000 }
```

Code must be a non-empty string up to 32 characters; order amount must be a non-negative whole number.

**Valid — 200**

```json
{
  "valid": true,
  "code": "XELEX500",
  "discountAmount": 500,
  "finalAmount": 4500
}
```

**Ineligible or unknown coupon — 200**

```json
{ "valid": false, "message": "Coupon code is invalid." }
```

The message also explains inactive, not-yet-active, expired, exhausted, or minimum-not-met coupons. Discount is capped by `maxDiscount` and `orderAmount`.

**Errors:** `400` invalid request body; `500` unexpected server error.

## Checkout calculation

### `POST http://localhost:4000/api/checkout/calculate`

Calculates a quote from current store settings and an optional coupon. Does not reserve coupon usage. `city` and `province` are required but currently do not change shipping fees.

**Headers:** `Content-Type: application/json`

**Body**

```json
{
  "quantity": 1,
  "couponCode": "XELEX500",
  "city": "Karachi",
  "province": "Sindh"
}
```

Quantity must be an integer from 1 to 20; city and province must be non-empty strings up to 100 characters; coupon code is optional and up to 32 characters.

**Success — 200**

```json
{
  "success": true,
  "data": {
    "quantity": 1,
    "actualPrice": 5499,
    "sellingPrice": 4999,
    "subtotal": 4999,
    "couponCode": "XELEX500",
    "couponDiscount": 500,
    "shippingCharges": 200,
    "totalDiscount": 500,
    "totalAmount": 4699,
    "currency": "PKR"
  }
}
```

Without a coupon, `couponCode` is empty and `couponDiscount` is zero. When a supplied coupon is ineligible, the route returns `200` with `{ "success": false, "message": "..." }`. Shipping is free when the item subtotal reaches `freeShippingAbove`.

**Errors:** `400` invalid request; `500` unexpected server error.

## Customers

### `GET http://localhost:4000/api/admin/customers`

Lists customers newest first. Admin authentication required.

**Success — 200**

```json
{
  "items": [
    {
      "_id": "<customerId>",
      "fullName": "Ayesha Khan",
      "phone": "03001234567",
      "email": "ayesha@example.com",
      "createdAt": "2026-11-03T10:00:00.000Z",
      "updatedAt": "2026-11-03T10:00:00.000Z"
    }
  ]
}
```

Email may be absent. **Errors:** `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/customers/:id`

Returns one customer. Admin authentication required; `:id` is the MongoDB customer ID.

**Success — 200:** customer document as shown above.

**Errors:** `400` invalid ID; `401` unauthorized; `404` customer not found; `500` unexpected server error.

The customer handlers are also mounted at `GET http://localhost:4000/api/v1/admin/customers` and `GET http://localhost:4000/api/v1/admin/customers/:id`.

## Orders

### `POST http://localhost:4000/api/orders`

Creates an order using the current checkout contract. Public.

**Headers:** `Content-Type: application/json`

**Body**

```json
{
  "customer": {
    "fullName": "Ayesha Khan",
    "phone": "03001234567",
    "email": "ayesha@example.com"
  },
  "quantity": 1,
  "couponCode": "XELEX500",
  "paymentMethod": "COD",
  "shippingAddress": {
    "address": "12 Example Road",
    "area": "Gulshan-e-Iqbal",
    "city": "Karachi",
    "province": "Sindh",
    "postalCode": "75300",
    "country": "Pakistan"
  }
}
```

Customer name is 2–100 characters, phone follows the accepted phone character/length pattern, optional email must be valid, quantity is 1–20, coupon is optional (maximum 32 characters), method is `COD` or `CARD`, address is 3–500 characters, city/province are required (1–100 characters), area is at most 100 characters, postal code at most 20, and country must be `Pakistan`.

**Success — 201, COD or zero-total card order**

```json
{
  "success": true,
  "data": {
    "id": "<orderId>",
    "orderNumber": "XL-1000",
    "orderStatus": "PLACED",
    "totalAmount": 4699
  }
}
```

**Success — 201, card order requiring Stripe checkout**

```json
{
  "success": true,
  "data": {
    "id": "<orderId>",
    "orderNumber": "XL-1000",
    "orderStatus": "PLACED",
    "totalAmount": 4699,
    "checkoutUrl": "https://checkout.stripe.com/...",
    "paymentId": "<paymentId>"
  }
}
```

The order’s prices, coupon discount, shipping, and total are calculated server-side. Customers are found or created by normalized phone. Coupon use is reserved when the order is submitted; it is released for failed checkout or cancellation. Card payments are confirmed by a verified Stripe webhook.

**Errors:** `400` invalid order, coupon code, or coupon minimum; `401` is not required for this public endpoint; `409` store unavailable, selected payment method disabled, coupon usage unavailable; `500` unexpected server/Stripe error.

### `POST http://localhost:4000/api/v1/orders` (legacy)

Creates an order using the legacy request format. Public.

**Headers:** `Content-Type: application/json`

**Body**

```json
{
  "fullName": "Ayesha Khan",
  "phone": "03001234567",
  "email": "ayesha@example.com",
  "address": "12 Example Road, Karachi",
  "quantity": 1,
  "voucherCode": "WELCOME",
  "paymentMethod": "cod"
}
```

`fullName` is 2–100 characters; `address` is 8–500; `phone` and optional email must be valid; optional alternate phone must match the phone pattern or be empty; quantity is 1–20; optional voucher is at most 32 characters; `paymentMethod` is `cod` or `stripe`.

**Success — 201, COD or zero-total Stripe order**

```json
{ "orderNumber": "XL-1000", "status": "placed", "total": 5199 }
```

**Success — 201, Stripe checkout required**

```json
{
  "orderNumber": "XL-1000",
  "status": "placed",
  "total": 5199,
  "checkoutUrl": "https://checkout.stripe.com/...",
  "paymentId": "<paymentId>"
}
```

Both current and legacy order creation routes use the shared sequential `XL-<number>` format. New installations start at `XL-1000`; historical order numbers are not rewritten. A voucher is counted when submitted and released when its payment fails or the order is cancelled.

**Errors:** `400` invalid order/voucher; `409` store or payment method unavailable or voucher exhausted; `500` unexpected server/Stripe error.

### `GET http://localhost:4000/api/admin/orders`

Lists orders newest first. Admin authentication required.

**Query parameters:** optional `status` (legacy lowercase status), optional `orderStatus` (uppercase current status), `page` (positive integer, default `1`), `limit` (integer 1–100, default `25`). If both status filters are supplied, `status` takes precedence.

**Success — 200**

```json
{
  "items": [
    {
      "_id": "<orderId>",
      "orderNumber": "XL-1000",
      "customer": { "_id": "<customerId>", "fullName": "Ayesha Khan", "phone": "03001234567" },
      "paymentMethod": "COD",
      "paymentStatus": "pending",
      "orderStatus": "PLACED",
      "totalAmount": 4699,
      "createdAt": "2026-11-03T10:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 25
}
```

**Errors:** `400` invalid filters; `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/v1/admin/orders` (legacy list)

Admin authentication required. Query parameters: optional lowercase `status`, positive `page` defaulting to `1`, and integer `limit` from 1 to 100 defaulting to `25`.

**Success — 200:** `{ "items": [<order with populated customer>], "total": 1, "page": 1, "limit": 25 }`.

**Errors:** `400` invalid filters; `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/orders/:id` and `GET http://localhost:4000/api/v1/admin/orders/:id`

Returns an order with customer `fullName`, `phone`, and `email` populated. Admin authentication required; `:id` is the MongoDB order ID. No query or body.

**Success — 200:** order document with populated `customer`.

**Errors:** `400` invalid ID; `401` unauthorized; `404` order not found; `500` unexpected server error.

## Order status management

### `PATCH http://localhost:4000/api/admin/orders/:id/status`

Changes status and records an order history entry. Admin authentication required.

**Headers:** bearer token and JSON content type.

**Body**

```json
{ "status": "confirmed", "reason": "Confirmed by admin" }
```

or

```json
{ "orderStatus": "CONFIRMED", "reason": "Confirmed by admin" }
```

`status` (legacy lowercase) or `orderStatus` (uppercase) is required; at least one must be provided. Enabled statuses are `PLACED` (default), `CONFIRMED`, `OUT_FOR_DELIVERY`, `DELIVERED`, and `CANCELLED`. Values are case-insensitive and accept spaces or underscores (for example, `"out for delivery"` and `"out_for_delivery"` both work). `PACKED` remains accepted for older orders. Optional `reason` is trimmed and at most 500 characters; it is also used as the cancellation reason when moving to `CANCELLED`.

**Success — 200**

```json
{ "orderNumber": "XL-1000", "status": "confirmed", "orderStatus": "CONFIRMED" }
```

**Errors:** `400` invalid status or ID; `401` unauthorized; `404` order not found; `409` concurrent status change; `500` unexpected server error.

### `PATCH http://localhost:4000/api/v1/admin/orders/:id/status` (legacy)

Admin authentication required. Accepts either a legacy lowercase `status` or current uppercase `orderStatus` (not `CANCELLED`); at least one must be provided.

**Body**

```json
{ "status": "confirmed" }
```

or

```json
{ "orderStatus": "CONFIRMED" }
```

**Success — 200**

```json
{ "orderNumber": "XL-1000", "status": "confirmed", "orderStatus": "CONFIRMED" }
```

**Errors:** `400` invalid status/ID; `401` unauthorized; `404` order not found; `409` concurrent status change; `500` unexpected server error.

## Order cancellation

### `PATCH http://localhost:4000/api/admin/orders/:id/cancel`

Cancels an order and stores cancellation reason, time, admin ID, and order status history. Admin authentication required.

**Headers:** bearer token and JSON content type.

**Body**

```json
{ "cancellationReason": "Customer requested cancellation" }
```

Reason is required, trimmed, non-empty, and at most 500 characters. Only `PLACED`, `CONFIRMED`, or `PACKED` orders can be cancelled. The update is atomic; only one concurrent cancellation succeeds.

**Success — 200**

```json
{
  "success": true,
  "message": "Order cancelled successfully",
  "data": {
    "orderNumber": "XL-1000",
    "orderStatus": "CANCELLED",
    "cancellationReason": "Customer requested cancellation",
    "cancelledAt": "2026-11-03T10:00:00.000Z"
  }
}
```

Paid orders are marked for manual refund processing (`refundStatus: "pending"`); cancellation does not claim that a refund has completed. Coupon/voucher usage is released.

**Errors:** `400` missing/invalid reason, invalid ID, or order status cannot be cancelled; `401` unauthorized; `404` order not found; `500` unexpected server error.

### `PATCH http://localhost:4000/api/v1/admin/orders/:id/cancel` (legacy-mounted alias)

The admin order router is mounted under `/api/v1` as well. This route uses the same body, validation, atomic transition, success response, and errors as `/api/admin/orders/:id/cancel`.

## Order status history

### `GET http://localhost:4000/api/admin/orders/:id/history`

Returns status history chronologically, including the updating admin’s email when present. Admin authentication required; `:id` is the order ID.

**Success — 200**

```json
{
  "items": [
    {
      "order": "<orderId>",
      "oldStatus": "",
      "newStatus": "PLACED",
      "note": "Order placed",
      "updatedBy": null,
      "createdAt": "2026-11-03T10:00:00.000Z"
    }
  ]
}
```

**Errors:** `400` invalid ID; `401` unauthorized; `404` order not found; `500` unexpected server error.

### `GET http://localhost:4000/api/v1/admin/orders/:id/history` (legacy-mounted alias)

Admin authentication required; same response and validation as the `/api` route.

## Order tracking

### `POST http://localhost:4000/api/orders/track`

Looks up an order by both order number and the customer’s normalized phone number. Public; phone matching is required.

**Headers:** `Content-Type: application/json`

**Body**

```json
{ "orderNumber": "XL-1000", "phone": "03001234567" }
```

Order number is required (maximum 64 characters); phone is required and must contain 7–24 allowed phone characters.

**Success — 200**

```json
{
  "success": true,
  "data": {
    "orderNumber": "XL-1000",
    "orderStatus": "PACKED",
    "paymentStatus": "PENDING",
    "totalAmount": 4699,
    "history": [
      { "status": "PLACED", "date": "2026-11-03T10:00:00.000Z" },
      { "status": "CONFIRMED", "date": "2026-11-03T11:00:00.000Z" },
      { "status": "PACKED", "date": "2026-11-03T12:00:00.000Z" }
    ]
  }
}
```

The response does not expose customer details or address. A phone mismatch and an unknown order return the same not-found response.

**Errors:** `400` invalid body; `404` order not found; `500` unexpected server error.

### `GET http://localhost:4000/api/v1/orders/track/:orderNumber` (legacy)

Public compatibility route. `:orderNumber` is uppercased before lookup. Unlike the phone-verified POST route, this legacy endpoint does not require phone verification; it only returns the limited fields below.

**Success — 200**

```json
{
  "orderNumber": "XL-1000",
  "status": "packed",
  "paymentStatus": "pending",
  "createdAt": "2026-11-03T10:00:00.000Z"
}
```

**Errors:** `404` `{ "error": "Order not found." }`; `500` unexpected server error.

## Payments

### `POST http://localhost:4000/api/payments/create`

Creates or reuses a Stripe Checkout session for an existing eligible card order. Public.

**Headers:** `Content-Type: application/json`

**Body**

```json
{ "orderId": "<orderId>" }
```

`orderId` must be a valid MongoDB ObjectId. The order must exist, use `CARD` or legacy `stripe`, be pending, not cancelled, and have a positive total. Amount/currency are derived from the order; clients cannot choose them.

**Success — 201, newly created session; 200, reused active session**

```json
{
  "success": true,
  "data": {
    "paymentId": "<paymentId>",
    "status": "PENDING",
    "checkoutUrl": "https://checkout.stripe.com/..."
  }
}
```

**Errors:** `400` invalid order ID; `404` order not found; `409` order is not eligible or has an unusable existing payment attempt; `503` Stripe is not configured; `500` unexpected server/Stripe error.

### `GET http://localhost:4000/api/admin/payments`

Lists payments newest first. Admin authentication required.

**Query parameters:** optional `status` (`PENDING`, `PROCESSING`, `PAID`, `FAILED`, `REFUNDED`), positive integer `page` (default `1`), integer `limit` from 1 to 100 (default `25`).

**Success — 200**

```json
{
  "items": [
    {
      "_id": "<paymentId>",
      "order": {
        "_id": "<orderId>",
        "orderNumber": "XL-1000",
        "paymentMethod": "CARD",
        "paymentStatus": "paid",
        "totalAmount": 4699
      },
      "provider": "stripe",
      "paymentMethod": "CARD",
      "transactionId": "pi_...",
      "amount": 4699,
      "currency": "PKR",
      "status": "PAID",
      "providerReference": "cs_...",
      "paidAt": "2026-11-03T10:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 25
}
```

**Errors:** `400` invalid filters; `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/payments/:id`

Returns one payment and a limited populated order summary. Admin authentication required; `:id` is the payment ID.

**Success — 200:** payment document with populated order fields as shown above.

**Errors:** `400` invalid ID; `401` unauthorized; `404` payment not found; `500` unexpected server error.

## Payment webhooks

### `POST http://localhost:4000/api/payments/webhook`

Stripe webhook endpoint. Stripe sends the raw JSON event body; the backend verifies the signature before processing. Do not send a parsed/reserialized body or generate the signature in application code.

**Headers:** `Content-Type: application/json`, `Stripe-Signature: <Stripe-generated-signature>`.

**Body:** raw Stripe event JSON. Configured event types: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `checkout.session.async_payment_failed`, and `charge.refunded`.

**Success — 200**

```json
{ "received": true }
```

Verified events update the payment record and, for order payment success/failure, update order status and history. Refund status is changed to refunded only on a verified fully-refunded charge event.

**Errors:** `400` missing/invalid signature or non-raw request body; `503` Stripe webhook secret or Stripe client is not configured; `500` unexpected processing error.

### `POST http://localhost:4000/api/v1/webhooks/stripe` (legacy alias)

Uses the same raw-body parsing, signature verification, event handling, response, and errors as `/api/payments/webhook`.

## Admin dashboard

All dashboard endpoints require an `Authorization` header with `Bearer` followed by the admin JWT. Sales totals use one rule across dashboard endpoints: count paid orders and COD orders only when delivered. Daily boundaries and grouping use `Asia/Karachi`.

### `GET http://localhost:4000/api/admin/dashboard/stats`

Returns overall order/customer totals and realized sales. No body or query parameters.

**Success — 200**

```json
{
  "success": true,
  "message": "Dashboard stats retrieved successfully.",
  "data": {
    "totalOrders": 20,
    "totalCustomers": 15,
    "totalSales": 49900,
    "todaySales": 4999,
    "pendingOrders": 3,
    "deliveredOrders": 12,
    "cancelledOrders": 1
  }
}
```

`pendingOrders` counts the `PLACED` status. **Errors:** `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/dashboard/recent-orders`

Returns at most the latest 10 orders by `createdAt` descending, with populated customer name/phone. No body or query parameters.

**Success — 200**

```json
{
  "success": true,
  "message": "Recent orders retrieved successfully.",
  "data": [
    {
      "orderNumber": "XL-1000",
      "customer": { "fullName": "Ayesha Khan", "phone": "03001234567" },
      "totalAmount": 4699,
      "paymentMethod": "CARD",
      "paymentStatus": "PAID",
      "orderStatus": "CONFIRMED",
      "createdAt": "2026-11-03T10:00:00.000Z"
    }
  ]
}
```

Empty store returns an empty `data` array. **Errors:** `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/dashboard/sales`

Returns sales and order counts per time bucket. Query parameters:

- `period`: `7days`, `30days`, or `12months`; defaults to `7days`.
- `startDate` and `endDate`: optional paired date-only values in `YYYY-MM-DD`. Both are required together; start must not be after end. Custom ranges are inclusive and bucketed daily.

Default ranges include today: the most recent 7 calendar days, 30 calendar days, or 12 calendar months including the current month.

**Example:** `GET /api/admin/dashboard/sales?period=7days`

**Success — 200**

```json
{
  "success": true,
  "message": "Sales report retrieved successfully.",
  "data": {
    "labels": ["2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"],
    "totalSales": [0, 0, 0, 0, 0, 12000, 4999],
    "totalOrders": [0, 0, 0, 0, 0, 2, 1],
    "currency": "PKR"
  }
}
```

For `12months`, labels use `YYYY-MM`; daily and custom ranges use `YYYY-MM-DD`. All arrays are aligned and empty buckets are zero-filled.

**Invalid filters — 400**

```json
{
  "success": false,
  "message": "Provide both startDate and endDate for a custom range.",
  "data": null
}
```

Other `400` cases include unsupported periods, malformed/impossible calendar dates, and start date after end date. `401` unauthorized; `500` unexpected server error.

### `GET http://localhost:4000/api/admin/dashboard/order-summary`

Returns current counts for each order status; no body or query parameters.

**Success — 200**

```json
{
  "success": true,
  "message": "Order summary retrieved successfully.",
  "data": {
    "PLACED": 3,
    "CONFIRMED": 2,
    "PACKED": 1,
    "OUT_FOR_DELIVERY": 1,
    "DELIVERED": 12,
    "CANCELLED": 1,
    "totalOrders": 20
  }
}
```

Statuses with no orders are returned as zero. **Errors:** `401` unauthorized; `500` unexpected server error.

The dashboard handlers are also mounted at `GET http://localhost:4000/api/v1/admin/dashboard/stats`, `GET http://localhost:4000/api/v1/admin/dashboard/recent-orders`, `GET http://localhost:4000/api/v1/admin/dashboard/sales`, and `GET http://localhost:4000/api/v1/admin/dashboard/order-summary`, with the same authentication, query parameters, and responses.

## Status and data reference

Order statuses: `PLACED` (default), `CONFIRMED`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`. `PACKED` is still accepted for orders created before it was retired. The legacy API also accepts/returns lowercase values: `placed`, `confirmed`, `out_for_delivery`, `delivered`, `cancelled`, with `packed` retained for backward compatibility.

Order payment statuses stored on orders are lowercase: `pending`, `paid`, `failed`. Payment records use uppercase: `PENDING`, `PROCESSING`, `PAID`, `FAILED`, `REFUNDED`.

Coupon dates use `startDate`/`expiryDate`; legacy voucher dates use `startsAt`/`expiresAt`. Coupon and voucher usage is incremented when an order using it is submitted, not when a quote is requested.

New orders from both order-creation routes use sequential order numbers beginning at `XL-1000` (for example, `XL-1000`, `XL-1001`). The value grows naturally to five digits after `XL-9999` and continues increasing; existing historical order numbers are not rewritten. A MongoDB counter allocates numbers atomically across concurrent requests. Failed order attempts can leave gaps in the sequence.
