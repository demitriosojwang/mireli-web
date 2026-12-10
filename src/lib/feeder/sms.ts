// Africa's Talking SMS Integration Module
// Handles automated SMS confirmations with 4-digit Boarding PIN,
// driver departure alerts, and instant driver payout notifications.

import { formatKenyanPhone } from './daraja';

export type SMSResult = {
  success: boolean;
  recipient: string;
  message: string;
  messageId: string;
  cost?: string;
  isSimulated: boolean;
};

// Low-level Africa's Talking SMS Sender
async function sendRawSMS(to: string, message: string): Promise<SMSResult> {
  const apiKey = process.env.AFRICASTALKING_API_KEY;
  const username = process.env.AFRICASTALKING_USERNAME;
  const senderId = process.env.AFRICASTALKING_SENDER_ID || 'MSAFIRI';
  const formattedTo = formatKenyanPhone(to);

  if (apiKey && username && username !== 'sandbox') {
    try {
      const url = 'https://api.africastalking.com/version1/messaging';
      const body = new URLSearchParams({
        username,
        to: `+${formattedTo}`,
        message,
        from: senderId,
      });

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          apiKey,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });

      const data = await res.json();
      const recipientData = data?.SMSMessageData?.Recipients?.[0];

      if (recipientData && recipientData.status === 'Success') {
        return {
          success: true,
          recipient: formattedTo,
          message,
          messageId: recipientData.messageId,
          cost: recipientData.cost,
          isSimulated: false,
        };
      }
    } catch (err) {
      console.warn("Africa's Talking live SMS call failed, using sandbox fallback:", err);
    }
  }

  // Simulated fallback logger for development / offline environments
  const simulatedId = `AT_MSG_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  console.log(`📱 [SIMULATED SMS to +${formattedTo}]: "${message}"`);

  return {
    success: true,
    recipient: formattedTo,
    message,
    messageId: simulatedId,
    cost: 'KES 0.80',
    isSimulated: true,
  };
}

// 1. Booking Confirmation SMS with 4-digit Uber Boarding PIN
export async function sendBookingConfirmationSMS(params: {
  phone: string;
  passengerName: string;
  trainCode: string;
  trainTime: string;
  stageName: string;
  plateNumber?: string;
  driverName?: string;
  boardingPin: string;
  receiptNumber: string;
}): Promise<SMSResult> {
  const {
    phone,
    passengerName,
    trainCode,
    trainTime,
    stageName,
    plateNumber = 'TBD',
    driverName = 'Driver',
    boardingPin,
    receiptNumber,
  } = params;

  const text = `Hongera ${passengerName}! Msafiri booking ${receiptNumber} confirmed for SGR ${trainCode} (${trainTime}). Your Boarding PIN is [ ${boardingPin} ]. Cab: ${plateNumber} (${driverName}). Pickup: ${stageName}. msafiri.co.ke`;

  return sendRawSMS(phone, text);
}

// 2. Real-Time Driver Departure Alert SMS
export async function sendDriverDepartureSMS(params: {
  phone: string;
  passengerName: string;
  plateNumber: string;
  stageName: string;
  etaMin: number;
}): Promise<SMSResult> {
  const { phone, passengerName, plateNumber, stageName, etaMin } = params;
  const text = `Habari ${passengerName}! Your msafiri cab (${plateNumber}) has departed for ${stageName}. ETA: ~${etaMin} min. Please be at the stage with your Boarding PIN ready.`;

  return sendRawSMS(phone, text);
}

// 2b. Login OTP SMS (server-side only)
export async function sendOtpSms(phone: string, code: string): Promise<SMSResult> {
  const text = `Msafriri: Your login code is ${code}. It expires in 10 minutes. Never share this code.`;
  return sendRawSMS(phone, text);
}

// 2c. Train delay alert — passengers holding bookings on the affected service
export async function sendTrainDelaySmsToPassenger(params: {
  phone: string;
  passengerName: string;
  trainCode: string;
  trainTime: string;
  delayMinutes: number;
  stageName: string;
}): Promise<SMSResult> {
  const { phone, passengerName, trainCode, trainTime, delayMinutes, stageName } = params;
  const text = `Habari ${passengerName}! SGR ${trainCode} (${trainTime}) is running ~${delayMinutes} min late today. Your msafiri cab pickup at ${stageName} will adjust automatically — check the app for your updated pickup time.`;
  return sendRawSMS(phone, text);
}

// 2d. Train delay alert — drivers positioned for the affected service
export async function sendTrainDelaySmsToDriver(params: {
  phone: string;
  driverName: string;
  trainCode: string;
  trainTime: string;
  delayMinutes: number;
}): Promise<SMSResult> {
  const { phone, driverName, trainCode, trainTime, delayMinutes } = params;
  const text = `Habari ${driverName}! SGR ${trainCode} (${trainTime}) is running ~${delayMinutes} min late today. Hold at your stage — do not depart early; pickup times shift with the train.`;
  return sendRawSMS(phone, text);
}

// 3. Automated Driver Payout SMS
export async function sendDriverPayoutSMS(params: {
  phone: string;
  driverName: string;
  amountKSh: number;
  txnId: string;
}): Promise<SMSResult> {
  const { phone, driverName, amountKSh, txnId } = params;
  const text = `Hongera ${driverName}! KSh ${amountKSh.toLocaleString()} has been disbursed to your M-Pesa for your completed SGR feeder trip. Ref: ${txnId}. Asante kwa kusafiri na msafiri!`;

  return sendRawSMS(phone, text);
}
