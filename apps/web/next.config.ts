import path from 'node:path';
import type { NextConfig } from 'next';

const isProd = process.env.NODE_ENV === 'production';

/** Origem da API (lida no build): o painel só conversa com ela e consigo mesmo. */
function apiOrigin(): string {
  try {
    return new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3333/api').origin;
  } catch {
    return '';
  }
}

/** Origem do logo da marca, quando é uma URL https (white label). */
function logoOrigin(): string {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_BRAND_LOGO_URL || '');
    return url.protocol === 'https:' ? ` ${url.origin}` : '';
  } catch {
    return '';
  }
}

/**
 * CSP: nada de scripts, estilos ou conexões de outros domínios, e o painel não abre dentro de
 * iframe (clickjacking). Next precisa de scripts inline; em dev também de eval e do websocket do HMR.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob:${logoOrigin()}`,
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin()}${isProd ? '' : ' ws: wss:'}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  ...(isProd ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }] : []),
];

const nextConfig: NextConfig = {
  // Build enxuto para Docker: só o necessário para `node apps/web/server.js`.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  transpilePackages: ['@recado/shared'],
  poweredByHeader: false,
  devIndicators: false,
  images: {
    unoptimized: true,
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
