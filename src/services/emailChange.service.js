const crypto = require('crypto');
const nodemailer = require('nodemailer');
const prisma = require('../config/db');

const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const RESEND_COOLDOWN_MS = 45 * 1000; // 45 seconds
const MAX_ATTEMPTS = 5;

// In-memory store keyed by authenticated userId
// Prevents concurrent email-change requests from overwriting or mixing purposes
const emailChangeSessions = new Map();

const hashOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');

const createTransporter = () => {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtpout.secureserver.net',
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
};

const sendEmail = async ({ to, subject, text, html }) => {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn('[EMAIL CHANGE] SMTP credentials not configured; skipping email send.');
    return;
  }
  const transporter = createTransporter();
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.FROM_EMAIL || 'noreply@vexatech.in',
    to,
    subject,
    text,
    html
  });
};

/**
 * Step 1: Send OTP to user's currently registered email address
 */
const sendCurrentEmailOtp = async (userId) => {
  const user = await prisma.users.findUnique({ where: { id: userId } });
  if (!user) throw new Error('Authenticated user not found.');

  const existing = emailChangeSessions.get(userId);
  const now = Date.now();
  if (existing && existing.lastSentAt && now - existing.lastSentAt < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - existing.lastSentAt)) / 1000);
    const err = new Error(`Please wait ${waitSec} seconds before requesting another OTP.`);
    err.statusCode = 429;
    throw err;
  }

  const otp = String(crypto.randomInt(100000, 999999));
  emailChangeSessions.set(userId, {
    step: 'VERIFY_CURRENT',
    currentEmail: user.email,
    currentOtpHash: hashOtp(otp),
    currentOtpExpiresAt: now + OTP_EXPIRY_MS,
    currentOtpAttempts: 0,
    currentVerified: false,
    newEmail: null,
    newOtpHash: null,
    newOtpExpiresAt: null,
    newOtpAttempts: 0,
    lastSentAt: now
  });

  await sendEmail({
    to: user.email,
    subject: 'Verify Your Email Change Request – VEXA Invoice',
    text: `You requested to change the email address associated with your VEXA Invoice account.\n\nYour verification code is: ${otp}\n\nThis code expires in 10 minutes. Do not share it with anyone.`,
    html: `
      <div style="font-family: sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-bottom: 12px;">Verify Your Email Change Request</h2>
        <p style="color: #475569; font-size: 14px; line-height: 1.6;">
          You requested to change the email address associated with your VEXA Invoice account.
        </p>
        <div style="margin: 20px 0; padding: 16px; background: #f8fafc; border-radius: 8px; text-align: center;">
          <span style="font-size: 28px; font-weight: 800; letter-spacing: 6px; color: #2563eb;">${otp}</span>
        </div>
        <p style="color: #64748b; font-size: 12px;">
          This code expires in 10 minutes. Do not share it with anyone.
        </p>
      </div>
    `
  });

  return { message: 'Verification code sent to your current email address.' };
};

/**
 * Step 1b: Verify OTP sent to current email
 */
const verifyCurrentEmailOtp = async (userId, otp) => {
  const session = emailChangeSessions.get(userId);
  if (!session || session.step !== 'VERIFY_CURRENT') {
    const err = new Error('No active email verification request found. Please request a new OTP.');
    err.statusCode = 400;
    throw err;
  }

  const now = Date.now();
  if (now > session.currentOtpExpiresAt) {
    emailChangeSessions.delete(userId);
    const err = new Error('Verification code has expired. Please request a new OTP.');
    err.statusCode = 400;
    throw err;
  }

  if (session.currentOtpAttempts >= MAX_ATTEMPTS) {
    emailChangeSessions.delete(userId);
    const err = new Error('Maximum verification attempts exceeded. Please start again.');
    err.statusCode = 429;
    throw err;
  }

  session.currentOtpAttempts += 1;
  if (hashOtp(String(otp).trim()) !== session.currentOtpHash) {
    const err = new Error('Invalid verification code. Please check and try again.');
    err.statusCode = 400;
    throw err;
  }

  session.currentVerified = true;
  session.currentOtpHash = null; // Invalidate after use
  session.step = 'ENTER_NEW_EMAIL';
  emailChangeSessions.set(userId, session);

  return { message: 'Current email verified successfully.' };
};

/**
 * Step 2 & 3: Validate new email and send OTP to new email address
 */
const sendNewEmailOtp = async (userId, newEmailRaw, confirmEmailRaw) => {
  const session = emailChangeSessions.get(userId);
  if (!session || !session.currentVerified) {
    const err = new Error('Please verify your current email address first.');
    err.statusCode = 400;
    throw err;
  }

  const newEmail = String(newEmailRaw || '').trim().toLowerCase();
  const confirmEmail = String(confirmEmailRaw || '').trim().toLowerCase();

  if (!newEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    const err = new Error('Please enter a valid new email address.');
    err.statusCode = 400;
    throw err;
  }

  if (newEmail !== confirmEmail) {
    const err = new Error('New email address and confirmation do not match.');
    err.statusCode = 400;
    throw err;
  }

  if (newEmail === String(session.currentEmail).toLowerCase()) {
    const err = new Error('New email address cannot be the same as your current email.');
    err.statusCode = 400;
    throw err;
  }

  const existingUser = await prisma.users.findFirst({
    where: { email: { equals: newEmail, mode: 'insensitive' } }
  });
  if (existingUser) {
    const err = new Error('This email address is already registered with another account.');
    err.statusCode = 409;
    throw err;
  }

  const now = Date.now();
  if (session.step === 'VERIFY_NEW' && session.lastSentAt && now - session.lastSentAt < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - session.lastSentAt)) / 1000);
    const err = new Error(`Please wait ${waitSec} seconds before requesting another OTP.`);
    err.statusCode = 429;
    throw err;
  }

  const otp = String(crypto.randomInt(100000, 999999));
  session.newEmail = newEmail;
  session.newOtpHash = hashOtp(otp);
  session.newOtpExpiresAt = now + OTP_EXPIRY_MS;
  session.newOtpAttempts = 0;
  session.step = 'VERIFY_NEW';
  session.lastSentAt = now;
  emailChangeSessions.set(userId, session);

  await sendEmail({
    to: newEmail,
    subject: 'Verify Your New Email Address – VEXA Invoice',
    text: `You requested to use this email address for your VEXA Invoice account.\n\nYour verification code is: ${otp}\n\nThis code expires in 10 minutes.`,
    html: `
      <div style="font-family: sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-bottom: 12px;">Verify Your New Email Address</h2>
        <p style="color: #475569; font-size: 14px; line-height: 1.6;">
          You requested to use this email address for your VEXA Invoice account.
        </p>
        <div style="margin: 20px 0; padding: 16px; background: #f8fafc; border-radius: 8px; text-align: center;">
          <span style="font-size: 28px; font-weight: 800; letter-spacing: 6px; color: #2563eb;">${otp}</span>
        </div>
        <p style="color: #64748b; font-size: 12px;">
          This code expires in 10 minutes.
        </p>
      </div>
    `
  });

  return { message: 'Verification code sent to your new email address.' };
};

/**
 * Step 4: Verify new email OTP and atomically update user's email
 */
const verifyNewEmailOtp = async (userId, otp) => {
  const session = emailChangeSessions.get(userId);
  if (!session || !session.currentVerified || session.step !== 'VERIFY_NEW' || !session.newEmail) {
    const err = new Error('No pending new email verification found. Please start again.');
    err.statusCode = 400;
    throw err;
  }

  const now = Date.now();
  if (now > session.newOtpExpiresAt) {
    const err = new Error('Verification code has expired. Please request a new OTP.');
    err.statusCode = 400;
    throw err;
  }

  if (session.newOtpAttempts >= MAX_ATTEMPTS) {
    emailChangeSessions.delete(userId);
    const err = new Error('Maximum verification attempts exceeded. Please start again.');
    err.statusCode = 429;
    throw err;
  }

  session.newOtpAttempts += 1;
  if (hashOtp(String(otp).trim()) !== session.newOtpHash) {
    const err = new Error('Invalid verification code. Please check and try again.');
    err.statusCode = 400;
    throw err;
  }

  // Recheck uniqueness before updating
  const existingUser = await prisma.users.findFirst({
    where: {
      email: { equals: session.newEmail, mode: 'insensitive' },
      id: { not: userId }
    }
  });
  if (existingUser) {
    emailChangeSessions.delete(userId);
    const err = new Error('This email address is already registered.');
    err.statusCode = 409;
    throw err;
  }

  const updatedUser = await prisma.users.update({
    where: { id: userId },
    data: { email: session.newEmail },
    select: { id: true, email: true, name: true }
  });

  // Consume & clear session so OTPs cannot be reused
  emailChangeSessions.delete(userId);

  return {
    message: 'Email Address Updated Successfully!',
    email: updatedUser.email
  };
};

module.exports = {
  sendCurrentEmailOtp,
  verifyCurrentEmailOtp,
  sendNewEmailOtp,
  verifyNewEmailOtp
};
