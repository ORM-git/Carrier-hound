export type BillingProvider = "razorpay" | "manual";

export type SubscriptionStatus =
  | "none"
  | "active"
  | "trialing"
  | "in_grace_period"
  | "past_due"
  | "canceled"
  /** Flag NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE only: an active plan whose stored end date has passed. */
  | "expired"
  | "unpaid"
  | "loading"
  | "unknown";

export interface AutoRenewConsent {
  agreed: boolean;
  version: string;
  timestamp: string;
}

export interface BillingPlan {
  id: string;
  name: string;
  description: string;
  provider: BillingProvider;
  currency: "INR";
  price: number; // in INR
  formattedPrice: string;
  period: "week" | "month" | "quarter";
  features: string[];
}

export interface UserSubscription {
  id: string;
  userId: string;
  provider: BillingProvider;
  subscriptionId?: string;
  planId?: string;
  /** Display name for planId, resolved where the catalogue already lives. Never a price. */
  planName?: string;
  currency: string;
  amount?: number;
  status: SubscriptionStatus;
  currentPeriodStart: string;
  currentPeriodEnd?: string;
  gracePeriodEnd?: string | null;
  cancelAtPeriodEnd: boolean;
  metadata?: Record<string, any>;
}

export interface ProAccessStatus {
  isPro: boolean;
  status: SubscriptionStatus;
  planName?: string;
  inGracePeriod: boolean;
  graceDaysLeft?: number;
  expirationDate?: string;
  isLoading?: boolean;
  isDefinitive?: boolean;
}
