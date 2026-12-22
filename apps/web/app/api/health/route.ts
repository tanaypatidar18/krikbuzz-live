import { NextResponse } from 'next/server';
import type { HealthResponse } from '@krikbuzz/shared';

export function GET() {
  const payload: HealthResponse = {
    status: 'ok',
    service: 'web',
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(payload, { status: 200 });
}
