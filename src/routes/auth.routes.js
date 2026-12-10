const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { authenticate } = require('../middleware/auth');

router.post('/send-otp', authController.sendOtp);
router.post('/verify-otp', authController.verifyOtp);
router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/forgot-password', authController.forgotPassword);
router.post('/reset-password', authController.resetPassword);
const emailChangeService = require('../services/emailChange.service');

router.post('/logout', authenticate, authController.logout);
router.get('/me', authenticate, authController.getMe);
router.put('/profile', authenticate, authController.updateProfile);
router.put('/business', authenticate, authController.updateBusiness);
router.delete('/account', authenticate, authController.deleteAccount);

// Two-step OTP Email Change Routes
router.post('/email-change/send-current-otp', authenticate, async (req, res, next) => {
  try {
    const result = await emailChangeService.sendCurrentEmailOtp(req.user.id);
    return res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

router.post('/email-change/verify-current-otp', authenticate, async (req, res, next) => {
  try {
    const result = await emailChangeService.verifyCurrentEmailOtp(req.user.id, req.body?.otp);
    return res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

router.post('/email-change/send-new-otp', authenticate, async (req, res, next) => {
  try {
    const result = await emailChangeService.sendNewEmailOtp(req.user.id, req.body?.new_email, req.body?.confirm_email);
    return res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

router.post('/email-change/verify-new-otp', authenticate, async (req, res, next) => {
  try {
    const result = await emailChangeService.verifyNewEmailOtp(req.user.id, req.body?.otp);
    return res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

module.exports = router;
