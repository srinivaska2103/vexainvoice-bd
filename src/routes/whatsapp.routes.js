const express = require('express');
const router = express.Router();
const whatsappController = require('../controllers/whatsappController');
const { authenticate } = require('../middleware/auth');
const { requireActiveSubscription, requirePlanFeature } = require('../middleware/subscription.middleware');

router.use(authenticate);
router.use(requireActiveSubscription);

// Connection Endpoints
router.get('/connection', whatsappController.getConnection);
router.post('/connect', whatsappController.connectAccount);
router.post('/test-message', whatsappController.sendTestMessage);
router.post('/disconnect', whatsappController.disconnectAccount);

// Wallet Endpoints
router.get('/wallet', whatsappController.getWallet);
router.post('/wallet/topup', whatsappController.addCredits);
router.post('/wallet/recharge/order', whatsappController.createRechargeOrder);
router.post('/wallet/recharge/verify', whatsappController.verifyRechargePayment);
router.get('/wallet/transactions', whatsappController.getTransactions);

// Campaign Endpoints (Premium Plan Only: vexa_new_offers_campaign & vexa_new_product_announcement)
router.post('/campaigns/estimate', requirePlanFeature('hasMarketingCampaigns', 'PREMIUM'), whatsappController.estimateCampaign);
router.post('/campaigns', requirePlanFeature('hasMarketingCampaigns', 'PREMIUM'), whatsappController.createCampaign);
router.get('/campaigns', requirePlanFeature('hasMarketingCampaigns', 'PREMIUM'), whatsappController.listCampaigns);
router.post('/campaigns/:id/cancel', requirePlanFeature('hasMarketingCampaigns', 'PREMIUM'), whatsappController.cancelCampaign);

// Message History Endpoints
router.get('/messages', whatsappController.listMessages);
router.get('/templates/status', whatsappController.getTemplatesStatus);

// Pricing Rate Endpoints
router.get('/rates', whatsappController.getRates);
router.put('/rates', whatsappController.updateRates);

module.exports = router;
