import { describe, expect, it } from 'vitest';
import { readFormWithin } from '../../app/lib/request-body';

const LIMIT = 100;

function post(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request('http://localhost/app/employees/import', {
    method: 'POST',
    body,
    headers,
    duplex: 'half',
  } as RequestInit);
}

describe('readFormWithin', () => {
  it('reads a form under the limit', async () => {
    const form = await readFormWithin(post(new URLSearchParams({ csv: 'email\nana@example.com' })), LIMIT);
    expect(form?.get('csv')).toBe('email\nana@example.com');
  });

  it('refuses by the declared length without reading the body', async () => {
    const request = post(new URLSearchParams({ csv: 'x' }), { 'content-length': String(LIMIT + 1) });
    expect(await readFormWithin(request, LIMIT)).toBeNull();
    expect(request.bodyUsed).toBe(false);
  });

  it('stops reading a body that runs past the limit when no length is declared', async () => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 40;
        controller.enqueue(new TextEncoder().encode('a'.repeat(40)));
        if (sent > 10 * LIMIT) controller.close();
      },
    });
    const request = post(stream, { 'content-type': 'application/x-www-form-urlencoded' });
    expect(await readFormWithin(request, LIMIT)).toBeNull();
    expect(sent).toBeLessThan(4 * LIMIT);
  });
});
