/**
 * NAP-S6: fiestapay deja de ser sitio, queda libre como dirección de reunión y el host exacto
 * redirige 302 a somospanas.com mientras el API histórico sigue vivo. Depende de Postgres 16.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { createPool, type Pool } from '../src/db/pool.js';
import { sha256 } from '../src/lib/ids.js';
import { DATABASE_URL, testConfig } from './harness.js';

const describeDb = DATABASE_URL ? describe : describe.skip;

const ROOT_HOST = 'somospanas.com';
const ROOT_ORIGIN = 'https://somospanas.com';
const FIESTAPAY_HOST = 'fiestapay.somospanas.com';

describeDb('NAP-S6 fiestapay como dirección de reunión', () => {
  const schema = `fp_s6_${randomBytes(5).toString('hex')}`;
  let pool: Pool;
  let adminPool: Pool;
  let app: FastifyInstance;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fp-s6-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><title>Viejo</title></head><body>SPA</body></html>');
    pool = createPool({ connectionString: DATABASE_URL!, schema });
    adminPool = createPool({ connectionString: DATABASE_URL!, max: 2 });
    await migrate(pool, { schema });
    app = await buildApp({
      pool,
      config: testConfig({
        NODE_ENV: 'production',
        SERVE_WEB: '1',
        WEB_DIST_DIR: dir,
        PUBLIC_ORIGIN: ROOT_ORIGIN,
        ALLOWED_ORIGINS: ROOT_ORIGIN,
      }),
      logger: false,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    if (adminPool) {
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await adminPool.end();
    }
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  function payload(title: string, preferredSubdomain: string) {
    const startsAt = new Date(Date.now() + 2 * 86_400_000);
    const endsAt = new Date(Date.now() + 3 * 86_400_000);
    return {
      title,
      template: 'casa',
      meal: 'cena',
      description: 'd',
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      location: 'Casa',
      includes: [],
      agenda: [],
      priceCents: 2500,
      capacity: 8,
      goalCents: null,
      minimumCents: null,
      preferredSubdomain,
    };
  }

  async function post(url: string, host: string, origin: string, body: Record<string, unknown>, cookie?: string) {
    const headers: Record<string, string> = { host, origin };
    if (cookie) headers.cookie = cookie;
    return app.inject({ method: 'POST', url, headers, payload: body });
  }

  it('sin reunión fiestapay: 302 en páginas, /e/<slug> a la dirección propia y API/media intactos', async () => {
    const created = await post('/api/events', ROOT_HOST, ROOT_ORIGIN, payload('Cumple', 'cumple'));
    expect(created.statusCode).toBe(200);
    const event = created.json<{ event: { slug: string; subdomain: string } }>().event;
    expect(event.subdomain).toBe('cumple');

    const page = await app.inject({ method: 'GET', url: '/', headers: { host: FIESTAPAY_HOST } });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe('https://somospanas.com/');

    const head = await app.inject({ method: 'HEAD', url: '/', headers: { host: FIESTAPAY_HOST } });
    expect(head.statusCode).toBe(302);

    const deep = await app.inject({
      method: 'GET',
      url: `/e/${event.slug}?x=1`,
      headers: { host: FIESTAPAY_HOST },
    });
    expect(deep.statusCode).toBe(302);
    expect(deep.headers.location).toBe('https://cumple.somospanas.com/?x=1');

    // Mutación desde la dirección propia de la reunión (origen fijado por el host, sin ALLOWED_ORIGINS).
    const joinCumple = await post(
      `/api/events/${event.slug}/join`,
      'cumple.somospanas.com',
      'https://cumple.somospanas.com',
      { name: 'Invitado' },
    );
    expect(joinCumple.statusCode).toBe(200);

    const health = await app.inject({ method: 'GET', url: '/api/health', headers: { host: FIESTAPAY_HOST } });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });
    const api = await app.inject({ method: 'GET', url: '/api/events', headers: { host: FIESTAPAY_HOST } });
    expect(api.statusCode).toBe(200);

    const media = await app.inject({ method: 'GET', url: '/media/avatar/token', headers: { host: FIESTAPAY_HOST } });
    expect(media.statusCode).not.toBe(302);
    expect(media.headers.location).toBeUndefined();
  });

  it('crear un sitio de grupo fiestapay se rechaza como nombre en uso, nunca con 500', async () => {
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, email_hash, password_hash, email_verified_at)
       VALUES ($1,$2,$3,$4,now())`,
      [userId, `s6-${randomBytes(4).toString('hex')}@example.test`, randomBytes(32), 'hash'],
    );
    const token = randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO sessions (id, token_hash, user_id) VALUES ($1,$2,$3)`, [
      randomUUID(),
      sha256(token),
      userId,
    ]);

    const res = await post(
      '/api/sites',
      ROOT_HOST,
      ROOT_ORIGIN,
      { slug: 'fiestapay', displayName: 'No' },
      `fp_session=${token}`,
    );
    expect(res.statusCode).toBe(409);
  });

  it('con reunión fiestapay el host resuelve como evento, no redirige y admite su mutación', async () => {
    const created = await post('/api/events', ROOT_HOST, ROOT_ORIGIN, payload('Reunión Fiesta', 'fiestapay'));
    expect(created.statusCode).toBe(200);
    const event = created.json<{ event: { slug: string; subdomain: string } }>().event;
    expect(event.subdomain).toBe('fiestapay');

    const info = await app.inject({ method: 'GET', url: '/api/host-info', headers: { host: FIESTAPAY_HOST } });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toEqual({ kind: 'event', slug: event.slug, subdomain: 'fiestapay' });

    const page = await app.inject({ method: 'GET', url: '/', headers: { host: FIESTAPAY_HOST } });
    expect(page.statusCode).toBe(200);

    const join = await post(
      `/api/events/${event.slug}/join`,
      FIESTAPAY_HOST,
      `https://${FIESTAPAY_HOST}`,
      { name: 'Invitada' },
    );
    expect(join.statusCode).toBe(200);
  });
});
