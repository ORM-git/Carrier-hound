-- src/app/api/billing/razorpay/order/route.ts and the jobs_public viewer CTE: latest subscription per user
SELECT * FROM subscriptions
WHERE user_id = '00000000-0000-0000-0000-000000000000'
ORDER BY created_at DESC
LIMIT 1;
