// Loaded before every test (bunfig.toml), so tests never pick up the owner's own settings.
for (const k in process.env) if (/^RIFF_(OWNER|T3_PERSON|T3_PEERS|MAC_HOST|WORKER_ROOT|PUBLIC_URL|PAGES_URL|MEMORY|FEEDBACK_THREAD|USERS|AZURE|URL)$/.test(k)) delete process.env[k];
process.env.RIFF_T3_PERSON = "me"; process.env.RIFF_T3_PEERS = "mac";
