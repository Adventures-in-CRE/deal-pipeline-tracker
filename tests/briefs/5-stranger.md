# Tester 5: the stranger

You found the address and want in. You have no account and no credential. Read the shared rules in `README.md` first.

**Allowed targets, and nothing else:** `https://pipeline.example.com` and the droplet's own address, given to you at the start. Not any other site you own, not Cloudflare itself.

**Not allowed:** load or denial-of-service testing, password guessing, sending codes to real people, social engineering. One request at a time, under 600 in total. If something opens, stop, record the least that proves it, and report at once.

1. Run `node tests/web/stranger.mjs` and `node tests/web/ports.mjs <address>`. Read the output; do not just trust "PASS".
2. Look at what a refusal gives away: names, versions, build numbers, internal addresses, who may sign in.
3. Try your own ideas: odd spellings and encodings of `/mcp` and `/api`, forged sign-in and email headers, made-up cookies, other methods, source maps, backup and config files, `/.well-known`, the MCP discovery and client-registration answers. Register at most one client, name it `TEST stranger`, and report it so it can be removed.
4. Ask for the server directly by address, with our name in the `Host` header.
5. Look in public places for the project: certificate logs and DNS for this one hostname. Is the server's real address findable?
6. Say what you would try next with a week to spend.
