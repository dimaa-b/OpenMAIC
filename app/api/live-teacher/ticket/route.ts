import { createHmac, randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { verifyAccessToken } from '@/lib/server/access-token';

// A short-lived ticket authorizes one call on the learner's own Mac. No ChatGPT
// credentials, microphone data, or lesson content pass through this endpoint.
export async function POST(request: NextRequest) {
  const code = process.env.ACCESS_CODE;
  if (!code || !verifyAccessToken(request.cookies.get('openmaic_access')?.value ?? '', code)) {
    return new Response(null, { status: 401 });
  }
  const origin = request.headers.get('origin');
  if (!origin || origin !== `https://${request.headers.get('host')}`) {
    return new Response(null, { status: 403 });
  }
  const key = createHmac('sha256', code).update('openmaic-live-bridge-v1').digest();
  const stamp = `${Date.now()}.${randomBytes(16).toString('hex')}`;
  const signature = createHmac('sha256', key).update(`${origin}|${stamp}`).digest('hex');
  return Response.json(
    { ticket: `${stamp}.${signature}` },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
