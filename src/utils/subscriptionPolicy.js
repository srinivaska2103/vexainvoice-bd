/**
 * Centralized Subscription Access Control Policy
 * Determines whether a company has valid operational access to VEXA Invoice modules.
 */

const DEFAULT_GRACE_PERIOD_DAYS = 3;

/**
 * Plan Feature Matrix (4 Tiers)
 * BASIC (₹199/mo | ₹1,999/yr): Core GST billing, POS, products, basic inventory, directory, basic reports, barcode support, single user.
 * STANDARD (₹399/mo | ₹3,999/yr): Everything in Basic + Advanced Inventory, Auto SKU, CRM, Ledgers, Purchase Orders, Returns, Quotations, Expenses, Advanced Reports, Employee Roles, WhatsApp Utility.
 * PREMIUM (₹699/mo | ₹6,999/yr): Everything in Standard + Customer Portal, Online Shop, QR Shopping, Customer Orders, WhatsApp Marketing Campaigns (Prepaid Wallet).
 * LIFETIME (₹19,999 one-time): Everything in Premium + Lifetime Licence, 1st year free domain & hosting.
 */
const PLAN_TIERS = {
  BASIC: {
    name: 'BASIC',
    price: 199.00,
    annualPrice: 1999.00,
    hasGstBilling: true,
    hasPosBilling: true,
    hasProducts: true,
    hasBasicInventory: true,
    hasBasicReports: true,
    hasCustomerSupplierDirectory: true,
    hasBarcodeSupport: true,
    hasSingleUserAccess: true,
    // Standard+
    hasAdvancedInventory: false,
    hasBarcodeAndSku: false,
    hasCrm: false,
    hasLedgers: false,
    hasPurchaseOrders: false,
    hasQuotations: false,
    hasReturns: false,
    hasExpenses: false,
    hasAdvancedReports: false,
    hasEmployeeRoles: false,
    hasUtilityWhatsapp: false,
    // Premium+
    hasCustomerPortal: false,
    hasOnlineShop: false,
    hasQrShopping: false,
    hasCustomerOrders: false,
    hasMarketingCampaigns: false,
    // Lifetime
    hasCustomDomain: false,
    hasServerHosting: false,
    isLifetimeAccess: false
  },
  STANDARD: {
    name: 'STANDARD',
    price: 399.00,
    annualPrice: 3999.00,
    hasGstBilling: true,
    hasPosBilling: true,
    hasProducts: true,
    hasBasicInventory: true,
    hasBasicReports: true,
    hasCustomerSupplierDirectory: true,
    hasBarcodeSupport: true,
    hasSingleUserAccess: false,
    // Standard+
    hasAdvancedInventory: true,
    hasBarcodeAndSku: true,
    hasCrm: true,
    hasLedgers: true,
    hasPurchaseOrders: true,
    hasQuotations: true,
    hasReturns: true,
    hasExpenses: true,
    hasAdvancedReports: true,
    hasEmployeeRoles: true,
    hasUtilityWhatsapp: true,
    // Premium+
    hasCustomerPortal: false,
    hasOnlineShop: false,
    hasQrShopping: false,
    hasCustomerOrders: false,
    hasMarketingCampaigns: false,
    // Lifetime
    hasCustomDomain: false,
    hasServerHosting: false,
    isLifetimeAccess: false
  },
  PREMIUM: {
    name: 'PREMIUM',
    price: 699.00,
    annualPrice: 6999.00,
    hasGstBilling: true,
    hasPosBilling: true,
    hasProducts: true,
    hasBasicInventory: true,
    hasBasicReports: true,
    hasCustomerSupplierDirectory: true,
    hasBarcodeSupport: true,
    hasSingleUserAccess: false,
    // Standard+
    hasAdvancedInventory: true,
    hasBarcodeAndSku: true,
    hasCrm: true,
    hasLedgers: true,
    hasPurchaseOrders: true,
    hasQuotations: true,
    hasReturns: true,
    hasExpenses: true,
    hasAdvancedReports: true,
    hasEmployeeRoles: true,
    hasUtilityWhatsapp: true,
    // Premium+
    hasCustomerPortal: true,
    hasOnlineShop: true,
    hasQrShopping: true,
    hasCustomerOrders: true,
    hasMarketingCampaigns: true,
    // Lifetime
    hasCustomDomain: false,
    hasServerHosting: false,
    isLifetimeAccess: false
  },
  LIFETIME: {
    name: 'LIFETIME',
    price: 19999.00,
    annualPrice: 19999.00,
    hasGstBilling: true,
    hasPosBilling: true,
    hasProducts: true,
    hasBasicInventory: true,
    hasBasicReports: true,
    hasCustomerSupplierDirectory: true,
    hasBarcodeSupport: true,
    hasSingleUserAccess: false,
    // Standard+
    hasAdvancedInventory: true,
    hasBarcodeAndSku: true,
    hasCrm: true,
    hasLedgers: true,
    hasPurchaseOrders: true,
    hasQuotations: true,
    hasReturns: true,
    hasExpenses: true,
    hasAdvancedReports: true,
    hasEmployeeRoles: true,
    hasUtilityWhatsapp: true,
    // Premium+
    hasCustomerPortal: true,
    hasOnlineShop: true,
    hasQrShopping: true,
    hasCustomerOrders: true,
    hasMarketingCampaigns: true,
    // Lifetime
    hasCustomDomain: true,
    hasServerHosting: true,
    isLifetimeAccess: true
  }
};

/**
 * Identify plan tier from subscription or company record
 */
const getPlanTier = (subscription, company, lifetimeLicense) => {
  if (lifetimeLicense || company?.self_shopping_status === 'LIFETIME_ACTIVE') {
    return 'LIFETIME';
  }

  const planName = (subscription?.subscription_plans?.plan_name || '').toUpperCase();
  const amount = Number(subscription?.amount || 0);

  if (planName.includes('LIFETIME') || amount >= 19000) {
    return 'LIFETIME';
  }

  if (
    planName.includes('PREMIUM') ||
    planName.includes('GROWTH') ||
    company?.self_shopping_status === 'GROWTH_ACTIVE' ||
    amount === 699 ||
    amount === 6999 ||
    amount === 999 ||
    amount === 3
  ) {
    return 'PREMIUM';
  }

  if (planName.includes('STANDARD') || amount === 399 || amount === 3999 || amount === 2) {
    return 'STANDARD';
  }

  return 'BASIC';
};

/**
 * Evaluate subscription access state
 * Supports signatures:
 *   evaluateSubscriptionAccess(subscription, company, lifetimeLicense)
 *   evaluateSubscriptionAccess(company, subscription, lifetimeLicense)
 *
 * @returns {Object} { allowed: boolean, reason: string, status: string, gracePeriodActive: boolean, daysRemaining: number, tier: string, features: Object }
 */
const evaluateSubscriptionAccess = (paramA, paramB, paramC = null) => {
  const now = new Date();

  // Distinguish parameters polymorphically
  let subscription = null;
  let company = null;
  let lifetimeLicense = paramC;

  // A company record always has `business_name`, whereas a subscription record has `business_id` and `plan_id`
  if (paramA && paramA.business_name) {
    // Called as (company, subscription, lifetimeLicense)
    company = paramA;
    subscription = paramB;
  } else if (paramB && paramB.business_name) {
    // Called as (subscription, company, lifetimeLicense)
    subscription = paramA;
    company = paramB;
  } else if (paramA && (paramA.plan_id || paramA.provider)) {
    subscription = paramA;
    company = paramB;
  } else {
    subscription = paramA;
    company = paramB;
  }

  // If company has verified Lifetime Plan (ONE_TIME_LICENSE), lifetime access includes all core features
  if (lifetimeLicense || company?.self_shopping_status === 'LIFETIME_ACTIVE') {
    return {
      allowed: true,
      canAccessApplication: true,
      canCreateTransactions: true,
      reason: 'Lifetime Plan Ownership (All core billing, online shop, and portal features included)',
      status: 'LIFETIME_ACTIVE',
      effectiveSubscriptionStatus: 'ACTIVE',
      effectiveLicenseStatus: 'ACTIVE',
      isLifetime: true,
      tier: 'LIFETIME',
      features: PLAN_TIERS.LIFETIME,
      gracePeriodActive: false,
      subscription
    };
  }

  // If no subscription record exists at all (Pay and Use product model)
  if (!subscription) {
    return {
      allowed: false,
      canAccessApplication: false,
      canCreateTransactions: false,
      reason: 'No active subscription found. VEXA Invoice is a commercial pay-and-use product. Please subscribe to continue.',
      status: 'NO_SUBSCRIPTION',
      effectiveSubscriptionStatus: 'NO_SUBSCRIPTION',
      effectiveLicenseStatus: 'INACTIVE',
      tier: 'RESTRICTED',
      features: { ...PLAN_TIERS.BASIC, hasGstBilling: false, hasPosBilling: false, hasProducts: false, hasBasicInventory: false, hasBasicReports: false },
      gracePeriodActive: false
    };
  }

  const tier = getPlanTier(subscription, company, lifetimeLicense);
  const features = PLAN_TIERS[tier] || PLAN_TIERS.BASIC;

  const rawStatus = subscription.status;
  const status = rawStatus ? String(rawStatus).toUpperCase() : 'PENDING';

  const {
    current_period_end,
    grace_period_deadline,
    cancel_at_period_end,
    effective_cancellation_date,
    trial_start_at,
    trial_end_at
  } = subscription;

  // 1. TRIALING Status: If a legacy trial record is encountered, treat it as expired under the Pay-and-Use model
  if (status === 'TRIALING') {
    return {
      allowed: false,
      canAccessApplication: false,
      canCreateTransactions: false,
      reason: 'VEXA Invoice is a commercial pay-and-use product. Please activate an active paid subscription to continue.',
      status: 'EXPIRED',
      effectiveSubscriptionStatus: 'EXPIRED',
      effectiveLicenseStatus: 'EXPIRED',
      tier: 'RESTRICTED',
      features,
      gracePeriodActive: false,
      isTrialExpired: true,
      trialActive: false,
      subscription
    };
  }

  // 2. ACTIVE Status
  if (status === 'ACTIVE') {
    // If cancellation was scheduled at period end
    if (cancel_at_period_end) {
      const expiry = effective_cancellation_date ? new Date(effective_cancellation_date) : (current_period_end ? new Date(current_period_end) : null);
      if (expiry && now > expiry) {
        return {
          allowed: false,
          canAccessApplication: false,
          canCreateTransactions: false,
          reason: 'Subscription period has ended following cancellation.',
          status: 'EXPIRED',
          effectiveSubscriptionStatus: 'EXPIRED',
          effectiveLicenseStatus: 'EXPIRED',
          tier: 'RESTRICTED',
          features,
          gracePeriodActive: false,
          subscription
        };
      }
      return {
        allowed: true,
        canAccessApplication: true,
        canCreateTransactions: true,
        reason: 'Subscription active until current period ends (cancellation scheduled)',
        status: 'CANCELLATION_SCHEDULED',
        effectiveSubscriptionStatus: 'ACTIVE',
        effectiveLicenseStatus: 'ACTIVE',
        tier,
        features,
        gracePeriodActive: false,
        subscription
      };
    }

    // Normal active period check
    if (current_period_end && now > new Date(current_period_end)) {
      // Past period end - check if in grace period
      const graceDeadline = grace_period_deadline ? new Date(grace_period_deadline) : new Date(new Date(current_period_end).getTime() + DEFAULT_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000);
      if (now <= graceDeadline) {
        const msRemaining = graceDeadline.getTime() - now.getTime();
        const daysRemaining = Math.max(1, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));
        return {
          allowed: true,
          canAccessApplication: true,
          canCreateTransactions: true,
          reason: `Subscription period elapsed, but grace period is active (${daysRemaining} day(s) remaining).`,
          status: 'PAST_DUE',
          effectiveSubscriptionStatus: 'PAST_DUE',
          effectiveLicenseStatus: 'ACTIVE',
          tier,
          features,
          gracePeriodActive: true,
          gracePeriodDaysRemaining: daysRemaining,
          daysRemaining,
          subscription
        };
      }
      return {
        allowed: false,
        canAccessApplication: false,
        canCreateTransactions: false,
        reason: 'Subscription billing period and grace period have expired.',
        status: 'EXPIRED',
        effectiveSubscriptionStatus: 'EXPIRED',
        effectiveLicenseStatus: 'EXPIRED',
        tier: 'RESTRICTED',
        features,
        gracePeriodActive: false,
        subscription
      };
    }

    return {
      allowed: true,
      canAccessApplication: true,
      canCreateTransactions: true,
      reason: 'Active subscription',
      status: 'ACTIVE',
      effectiveSubscriptionStatus: 'ACTIVE',
      effectiveLicenseStatus: 'ACTIVE',
      tier,
      features,
      gracePeriodActive: false,
      subscription
    };
  }

  // 3. PAST_DUE or PAYMENT_FAILED (with configured Grace Period)
  if (status === 'PAST_DUE' || status === 'PAYMENT_FAILED') {
    const graceDeadline = grace_period_deadline 
      ? new Date(grace_period_deadline) 
      : (current_period_end 
          ? new Date(new Date(current_period_end).getTime() + DEFAULT_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000)
          : null);

    if (graceDeadline && now <= graceDeadline) {
      const msRemaining = graceDeadline.getTime() - now.getTime();
      const daysRemaining = Math.max(1, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));
      return {
        allowed: true,
        canAccessApplication: true,
        canCreateTransactions: true,
        reason: `Payment renewal failed, but grace period is active (${daysRemaining} day(s) remaining).`,
        status: status,
        effectiveSubscriptionStatus: status,
        effectiveLicenseStatus: 'ACTIVE',
        tier,
        features,
        gracePeriodActive: true,
        gracePeriodDaysRemaining: daysRemaining,
        daysRemaining,
        graceDeadline,
        subscription
      };
    }

    return {
      allowed: false,
      canAccessApplication: false,
      canCreateTransactions: false,
      reason: 'Subscription payment failed and grace period has expired. Please retry payment.',
      status: status,
      effectiveSubscriptionStatus: status,
      effectiveLicenseStatus: 'EXPIRED',
      tier: 'RESTRICTED',
      features,
      gracePeriodActive: false,
      subscription
    };
  }

  // 4. PENDING
  if (status === 'PENDING') {
    return {
      allowed: false,
      canAccessApplication: false,
      canCreateTransactions: false,
      reason: 'Subscription authorization is pending completion.',
      status: 'PENDING',
      effectiveSubscriptionStatus: 'PENDING',
      effectiveLicenseStatus: 'PENDING',
      tier: 'RESTRICTED',
      features,
      gracePeriodActive: false,
      subscription
    };
  }

  // 5. CANCELLED
  if (status === 'CANCELLED') {
    if (effective_cancellation_date && now <= new Date(effective_cancellation_date)) {
      return {
        allowed: true,
        canAccessApplication: true,
        canCreateTransactions: true,
        reason: 'Subscription cancelled but access remains active until the end of the paid billing cycle.',
        status: 'CANCELLED_ACTIVE',
        effectiveSubscriptionStatus: 'ACTIVE',
        effectiveLicenseStatus: 'ACTIVE',
        tier,
        features,
        gracePeriodActive: false,
        effectiveDate: effective_cancellation_date,
        subscription
      };
    }

    return {
      allowed: false,
      canAccessApplication: false,
      canCreateTransactions: false,
      reason: 'Subscription is cancelled. Please subscribe to restore full access.',
      status: 'CANCELLED',
      effectiveSubscriptionStatus: 'CANCELLED',
      effectiveLicenseStatus: 'CANCELLED',
      tier: 'RESTRICTED',
      features,
      gracePeriodActive: false,
      subscription
    };
  }

  // 6. EXPIRED or SUSPENDED
  const statusStr = status ? String(status).toLowerCase() : 'expired';
  return {
    allowed: false,
    canAccessApplication: false,
    canCreateTransactions: false,
    reason: `Subscription is ${statusStr}. Please renew or update your payment mandate.`,
    status: status || 'EXPIRED',
    effectiveSubscriptionStatus: status || 'EXPIRED',
    effectiveLicenseStatus: 'EXPIRED',
    tier: 'RESTRICTED',
    features,
    gracePeriodActive: false,
    subscription
  };
};

module.exports = {
  DEFAULT_GRACE_PERIOD_DAYS,
  PLAN_TIERS,
  getPlanTier,
  evaluateSubscriptionAccess
};
