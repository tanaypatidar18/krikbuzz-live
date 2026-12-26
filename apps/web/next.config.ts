import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const currentDir = dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@krikbuzz/shared'],
  poweredByHeader: false,
  outputFileTracingRoot: resolve(currentDir, '../../'),
  async rewrites() {
    const rawTarget = process.env['API_PROXY_TARGET']?.trim();
    if (!rawTarget) {
      return [];
    }
    const proxyTarget = rawTarget.replace(/\/+$/, '');
    if (!/^https?:\/\/[^/\s]+/i.test(proxyTarget)) {
      throw new Error('API_PROXY_TARGET must be an absolute http(s) origin URL.');
    }
    // `beforeFiles` ensures `/api/health` also proxies to Render so frontend health probes
    // reflect real backend availability while keeping auth/guest cookies first-party on Vercel.
    return {
      beforeFiles: [
        {
          source: '/api/:path*',
          destination: `${proxyTarget}/api/:path*`,
        },
      ],
    };
  },
};

export default nextConfig;
