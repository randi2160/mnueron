import { describe, expect, it } from 'vitest';
import { containsSecret, maskInput, redact } from '../../src/store/redactor.js';

// Made-up values. Split where a scanner would take them for real ones.
const PW = 'Corr3ct!Horse';
const at = (scheme: string, rest: string) => scheme + ':/' + '/' + rest;

describe('passwords and keys known by their name', () => {
  const masked: Array<[string, string, string?]> = [
    ['.NET connection string', `Host=db.example.com;Port=5432;Username=app;Password=${PW};SSL Mode=Require`],
    ['.NET, in JSON', `"DefaultConnection": "Host=db;Username=app;Password=${PW}"`],
    ['.NET, with a space', `Server=db; Password = ${PW}; Database=x`],
    ['Pwd', `Server=db;Uid=app;Pwd=${PW}`],
    ['environment variable', `export DB_PASSWORD=${PW}\nnext`],
    ['PGPASSWORD', `PGPASSWORD=${PW} psql -h db`],
    ['SMTP_PASS', `SMTP_PASS=${PW}`],
    ['JSON', `{"user":"a","password":"${PW}"}`],
    ['escaped JSON', `{\\"password\\": \\"${PW}\\"}`],
    ['single quotes', `password = '${PW}'`],
    ['YAML', `password: ${PW}`],
    ['command line', `tool --password=${PW} --x`],
    ['web address', `https://x.example/?password=${PW}&next=1`],
    ['comma and ampersand inside', 'Host=db;Password=Ab,c&d9<x!;Port=1', 'Ab,c&d9<x!'],
    ['AWS secret', 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG+bPxRfiCYzzzzKEY9', 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYzzzzKEY9'],
    ['AWS secret in settings', '"SecretKey": "wJalrXUtnFEMI/K7MDENG+bPxRfiCYzzzzKEY9"', 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYzzzzKEY9'],
    ['provider key', 'AiProviders__FalApiKey=0a1b2c3d-1111-2222:9f8e7d6c5b4a', '0a1b2c3d-1111-2222:9f8e7d6c5b4a'],
    ['camelCase key', "apiKey: '9f8e7d6c5b4a3210'", '9f8e7d6c5b4a3210'],
    ['Azure', 'AccountName=x;AccountKey=abc123DEF456ghi789==;EndpointSuffix=y', 'abc123DEF456ghi789=='],
    ['Postgres address', at('postgres', `app:${PW}@db.example.com:5432/x`)],
    ['address with @ in the password', at('postgresql', 'app:p@ss9w@db.example.com/x'), 'p@ss9w'],
    ['MongoDB', at('mongodb+srv', `app:${PW}@c.example.net/x`)],
    ['Redis without a user', at('redis', `:${PW}@cache:6379`)],
    ['https', at('https', `me:${PW}@git.example.com/r.git`)],
  ];
  it.each(masked)('masks: %s', (_name, text, value = PW) => {
    const r = redact(text);
    expect(r.content).not.toContain(value);
    expect(r.content).toContain('[REDACTED:');
    expect(r.count).toBe(1);
    expect(containsSecret(text)).toBe(true);
    // A second pass changes nothing.
    expect(redact(r.content)).toEqual({ content: r.content, count: 0, kinds: [] });
  });

  it('keeps everything around the password', () => {
    expect(redact(`Host=db;Password=${PW};Port=1`).content).toBe('Host=db;Password=[REDACTED:password];Port=1');
    expect(redact(`{"password":"${PW}","a":1}`).content).toBe('{"password":"[REDACTED:password]","a":1}');
    expect(redact(`?password=${PW}&next=1`).content).toBe('?password=[REDACTED:password]&next=1');
    expect(redact(at('postgres', `app:${PW}@db/x`)).content).toBe(at('postgres', 'app:[REDACTED:url_basic_auth]@db/x'));
  });

  const kept = [
    'The password must be at least 8 characters long.', 'password: string;', 'password?: string', 'interface A { apiKey: string }',
    'const password = getPassword();', 'const password = req.body.password;', 'connect(user=user, password=db_password)', 'login(password=password)',
    'if (password === other) return', 'password == null', 'label: "Password", password: "Enter your password"', 'password: "Password must be at least 8 characters"',
    'DB_PASSWORD=${DB_PASSWORD}', 'Password=<your password>', 'password: "your-password-here"', 'PASSWORD=changeme', 'apiKey: process.env.API_KEY',
    'api_key: "YOUR_API_KEY"', 'PWD=/home/ubuntu/app', 'OLDPWD=/tmp', 'resetPassword: "/reset-password"', '<input type="password" name="password">',
    'secret: STUDIO_OPENAI_API_KEY', 'secret = "production/db"', 'forgot_password: "Forgot password?"', 'http://localhost:3000/users/me@example.com',
    at('postgres', 'app:$DB_PASS@db/x'), at('postgres', 'app:<password>@db/x'), 'passwordHash: "abc123def456"', 'compass=north1234', 'git@github.com:me/repo.git',
    'const accessKey = process.env.S3_ACCESS_KEY_2;', 'mode === "x" ? "password" : "current-password"',
    'commit 9f8e7d6c5b4a3210', 'tokens: 1234567890123456', 'Password: Yes', 'see [password](https://example.com/docs/1)', 'api key: ask Sam',
  ];
  it.each(kept)('leaves alone: %s', (text) => { expect(redact(text)).toEqual({ content: text, count: 0, kinds: [] }); });

  it('is quick on long and odd text', () => {
    for (const s of ['a.'.repeat(200_000), 'password'.repeat(50_000), 'x-'.repeat(200_000), 'password="'.repeat(40_000), 'a://b:'.repeat(60_000), 'secret=' + 'A1'.repeat(200_000)]) {
      const t = Date.now(); redact(s); expect(Date.now() - t).toBeLessThan(3000);
    }
  });
});

describe('maskInput', () => {
  it('masks the text and the title and says so', () => {
    const r = maskInput({ content: `Password=${PW}`, metadata: { title: `fix DB_PASSWORD=${PW}`, message_count: 2 } });
    expect(JSON.stringify(r)).not.toContain(PW);
    expect(r.metadata).toMatchObject({ message_count: 2, redacted_count: 2, redacted_kinds: ['password'] });
    expect(maskInput(r).metadata).toEqual(r.metadata);
  });
  it('returns clean input as it is', () => { const x = { content: 'hello' }; expect(maskInput(x)).toBe(x); });
});
