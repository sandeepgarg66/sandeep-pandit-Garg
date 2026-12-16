import { validateContactForm, type ContactFormInput } from '../src/lib/contactValidation.ts';
import { getAdminFirestoreDb, loadFirebaseConfig } from './firebaseAdmin.ts';
import { RoleServiceHttpError } from './roleService.ts';

export interface ContactSubmissionRecord {
  id: string;
  fullName: string;
  email: string;
  subject: string;
  message: string;
  status: 'New';
  createdAt: string;
  source: 'server_api';
  callerUid?: string;
}

export async function executeSubmitContactMessage(params: {
  body: Partial<ContactFormInput>;
  callerUid?: string;
  callerIdToken?: string;
  webhookUrl?: string;
  persistViaAdminSdk?: (record: ContactSubmissionRecord) => Promise<void>;
}): Promise<{
  success: true;
  ticketId: string;
  deliveryChannel: 'webhook' | 'firestore_admin' | 'firestore_user_token';
  message: string;
}> {
  const validation = validateContactForm(params.body || {});
  if (!validation.valid) {
    const firstErr =
      validation.errors.fullName ||
      validation.errors.email ||
      validation.errors.subject ||
      validation.errors.message ||
      'Invalid contact form input.';
    throw new RoleServiceHttpError(400, firstErr);
  }

  const nowIso = new Date().toISOString();
  const ticketId = `contact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const record: ContactSubmissionRecord = {
    id: ticketId,
    fullName: validation.sanitized.fullName,
    email: validation.sanitized.email,
    subject: validation.sanitized.subject,
    message: validation.sanitized.message,
    status: 'New',
    createdAt: nowIso,
    source: 'server_api',
    ...(params.callerUid ? { callerUid: params.callerUid } : {})
  };

  const webhookUrl = params.webhookUrl ?? process.env.CONTACT_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(webhookUrl);
    } catch {
      throw new RoleServiceHttpError(502, 'Configured contact webhook URL is invalid.');
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new RoleServiceHttpError(502, 'Configured contact webhook URL must use HTTP or HTTPS.');
    }

    let res: Response;
    try {
      res = await fetch(parsedUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record),
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      throw new RoleServiceHttpError(
        502,
        'Contact webhook could not be reached. / संदेश भेजने में सर्वर संपर्क त्रुटि हुई।'
      );
    }
    if (!res.ok) {
      throw new RoleServiceHttpError(
        502,
        `Contact webhook rejected delivery (HTTP ${res.status}). / संदेश भेजने में सर्वर त्रुटि हुई।`
      );
    }
    return {
      success: true,
      ticketId,
      deliveryChannel: 'webhook',
      message: 'आपका संदेश सफलतापूर्वक प्राप्त हो गया है। / Your message has been received.'
    };
  }

  if (params.persistViaAdminSdk) {
    await params.persistViaAdminSdk(record);
    return {
      success: true,
      ticketId,
      deliveryChannel: 'firestore_admin',
      message: 'आपका संदेश सफलतापूर्वक सहेजा गया है। / Your message has been saved.'
    };
  }

  const adminDb = getAdminFirestoreDb();
  if (adminDb) {
    await adminDb.collection('contactMessages').doc(ticketId).set(record);
    return {
      success: true,
      ticketId,
      deliveryChannel: 'firestore_admin',
      message: 'आपका संदेश सफलतापूर्वक सहेजा गया है। / Your message has been saved.'
    };
  }

  if (params.callerIdToken) {
    const cfg = loadFirebaseConfig();
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      cfg.projectId
    )}/databases/${encodeURIComponent(cfg.firestoreDatabaseId)}/documents/contactMessages/${encodeURIComponent(ticketId)}`;

    const fields: Record<string, { stringValue: string }> = {
      id: { stringValue: record.id },
      fullName: { stringValue: record.fullName },
      email: { stringValue: record.email },
      subject: { stringValue: record.subject },
      message: { stringValue: record.message },
      status: { stringValue: record.status },
      createdAt: { stringValue: record.createdAt },
      source: { stringValue: record.source }
    };
    if (record.callerUid) {
      fields.callerUid = { stringValue: record.callerUid };
    }

    let res: Response;
    try {
      res = await fetch(docUrl, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.callerIdToken}`
        },
        body: JSON.stringify({ fields }),
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      throw new RoleServiceHttpError(
        502,
        'Unable to connect to Firestore contact service. / संदेश सहेजने में नेटवर्क त्रुटि हुई।'
      );
    }

    if (res.ok) {
      return {
        success: true,
        ticketId,
        deliveryChannel: 'firestore_user_token',
        message: 'आपका संदेश सफलतापूर्वक सहेजा गया है। / Your message has been saved.'
      };
    }

    throw new RoleServiceHttpError(
      res.status >= 400 && res.status < 500 ? 400 : 502,
      'Could not persist contact message via server channel. Please retry.'
    );
  }

  throw new RoleServiceHttpError(
    503,
    'Server-side contact relay is unavailable in unauthenticated fallback mode.'
  );
}
