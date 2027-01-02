// Shapes returned by the QWED server (qwed-verification), as of main after
// #484 (#493, #495, #496). Fields added there are optional: an older server
// does not send them.

export type Verdict = 'VERIFIED' | 'UNVERIFIABLE' | 'BLOCKED';
export type Admission = 'ADMIT' | 'DENY';

export interface User {
  id: string;
  email: string;
  org_id: string;
  /** The organisation's display name (qwed-verification #518): null when the server cannot read it, absent before. */
  org_name?: string | null;
  role: string;
}

/** POST /auth/signin */
export interface SignInResponse {
  access_token: string;
  token_type: string;
  user: User;
}

/**
 * One row of GET /audit/logs and GET /audit/logs/{id}.
 *
 * `status` is derived on the server from `is_verified` ("verified" or
 * "blocked"), so an UNVERIFIABLE result also reads "blocked". The dashboard
 * never uses it as the verdict. It uses `verdict`, which the server reads
 * from the stored result (#484), and falls back to reading
 * `verification_result` itself on a server that does not send `verdict`.
 * Neither is an admission.
 */
export interface AuditLog {
  id: string;
  request_input: string;
  verification_result: string;
  engine_used: string;
  status: string;
  /**
   * How long the server took, from the request to the row (#528): null when
   * it did not measure. A server before #528 sends 0 for every row.
   */
  latency_ms?: number | null;
  created_at: string;
  /** The stored verdict, or null when the result holds none (#484). */
  verdict?: Verdict | null;
  /** This row's chain entry hash (#484); null on a row outside the chain. */
  entry_hash?: string | null;
  /** The hash this row links to. Detail route only (#484). */
  previous_hash?: string | null;
  /** The row's HMAC signature. Detail route only (#484). */
  hmac_signature?: string | null;
  /** The ApiKey id that made the request; null when no key did or before #484. */
  api_key_id?: string | null;
  /** The server version that wrote the row; null before #484. */
  verifier_version?: string | null;
  /**
   * The engine releases installed in the server that wrote the row, as JSON
   * text (qwed-verification 16.0.0); null on a row written before.
   */
  engine_versions?: string | null;
  /**
   * The text the row's proof_ref is the SHA-256 of. Detail route only
   * (qwed-verification 16.0.0). Null where the row has no proof_ref, where the
   * text was too long to store, and on a row written before.
   */
  proof_evidence?: string | null;
  /** The evidence's length in characters, also when it was too long to store. */
  proof_evidence_chars?: number | null;
  /**
   * The admission the row's route decided (#307): "ADMIT" or "BLOCKED" on the
   * verify routes, "ADMIT" or "DENY" on /verification-context/from-diagnostic,
   * null where the route decides none or on a row written before it was stored.
   */
  admission?: string | null;
}

/** GET /audit/logs */
export interface AuditLogList {
  total: number;
  logs: AuditLog[];
  /** Cursor for the next page: set when the page is full, else null (#484). */
  next_before?: string | null;
}

/**
 * One page of the ledger. `nextBefore` is the cursor for older rows, null
 * when there are none, and undefined when the server does not page at all.
 */
export interface AuditLogPage {
  logs: AuditLog[];
  nextBefore: string | null | undefined;
}

/**
 * One row of GET /admin/security/events (#486). The server masks anything
 * shaped like an API key or agent token in `reason` and `query`.
 */
export interface SecurityEvent {
  id: string;
  timestamp: string;
  /** For example SECRET_LEAK_AUTO_REVOKED. */
  event_type: string;
  /** low, medium, high or critical, as the writer set it. */
  severity: string;
  security_layer: string | null;
  reason: string;
  query: string;
  user_id: number | null;
}

/** GET /admin/security/events */
export interface SecurityEventList {
  total: number;
  next_before: string | null;
  events: SecurityEvent[];
}

/** One page of security events, with the cursor for older ones or null. */
export interface SecurityEventPage {
  events: SecurityEvent[];
  nextBefore: string | null;
}

/**
 * One row of GET /auth/api-keys. The server lists only active keys and does
 * not return the owner, expiry or rotation state yet.
 */
export interface ApiKeyItem {
  id: string;
  name: string;
  key_preview: string;
  created_at: string;
  last_used_at: string | null;
  is_revoked: boolean;
  // From qwed-verification #504; absent on an older server.
  /** Null when the key does not expire. */
  expires_at?: string | null;
  rotation_required?: boolean;
  /** Null for a key with no user, or one whose user is not in the key's organisation. */
  owner?: { id: string; email: string } | null;
}

/** GET /agents (qwed-verification #527): one agent of the organisation. Owners and admins only; no token. */
export interface AgentSummary {
  id: number;
  name: string;
  type: string;
  /** active, suspended or deactivated */
  status: string;
  created_at: string;
  /** Null until the agent authenticates. */
  last_active: string | null;
}

/** GET /agents/{agent_id}/activity: an agent's activity, newest first. */
export interface AgentActivity {
  agent_id: number;
  agent_name: string;
  total_activities: number;
  current_cost_today: number;
  max_cost_per_day: number;
  activities: {
    type: string;
    description: string;
    /** As the server stored it: blocked, success, failed, or a verification status. */
    status: string;
    cost: number;
    timestamp: string;
  }[];
}

/** GET /admin/security/threats/{org_id} (#68). The threat level is the server's rating. */
export interface ThreatSummary {
  organization_id: number;
  period_hours: number;
  threat_level: string;
  metrics: {
    total_events: number;
    blocked_attempts: number;
    high_severity_events: number;
    recent_failures_10min: number;
  };
  security_layer_breakdown: Record<string, number>;
  generated_at: string;
}

/** GET /auth/users (qwed-verification #507): one user of the organisation. Owners and admins only. */
export interface OrgUser {
  id: string;
  email: string;
  /** owner, admin, member or viewer */
  role: string;
  is_active: boolean;
  created_at: string;
}

/** POST /auth/api-keys. `key` is the full key, returned this once only. */
export interface ApiKeyCreated {
  id: string;
  name: string;
  key: string;
  created_at: string;
}

/** POST /admin/keys/rotate (#56): the key that replaced the rotated one, its secret shown once. */
export interface ApiKeyRotated {
  oldKeyId: string;
  newKeyId: string;
  newKeyPreview: string;
  newKey: string;
}

/** GET /admin/compliance/verify/{log_id} (needs an owner or admin API key). */
export interface EntryCheck {
  valid: boolean;
  legacy?: boolean;
  checks: {
    hash_valid?: boolean;
    signature_valid?: boolean;
    chain_valid?: boolean;
  };
  errors: string[];
  log_id?: number;
  timestamp?: string;
}

/**
 * How a compliance route is called: with the signed-in session (a server
 * after #485) or with an owner or admin API key (any server).
 */
export type ComplianceAuth = { session: string } | { apiKey: string };

/** A public key from GET /.well-known/jwks.json, which checks the server's attestations. */
export interface Jwk {
  kid?: string;
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  alg?: string;
  use?: string;
}

export interface Jwks {
  keys: Jwk[];
}

/** GET /health (#50). The fields a server sends may vary, so each is optional. */
export interface ServerHealth {
  status?: string;
  service?: string;
  version?: string;
  timestamp?: string;
}

/**
 * GET /admin/compliance/verify-trail (#485): the signature and hash-chain
 * check of every audit entry in a period. VERIFIED only when there are
 * entries and all check out, with a proof_ref over the range checked.
 */
export interface TrailCheck {
  status: 'VERIFIED' | 'NOT_VERIFIED' | 'NO_ENTRIES';
  proof_ref: string | null;
  evidence: {
    first_entry_id: number | null;
    last_entry_id: number | null;
    entries: number;
    head_hash: string | null;
  } | null;
  /** What the check covers, in the server's words. */
  scope: string;
  /** Null when the check could not run. */
  total_entries: number | null;
  verified_entries: number | null;
  failed_entries: number | null;
  first_failed_entry_id: number | null;
  legacy_entries: number | null;
  errors: string[];
  total_errors: number;
  errors_truncated: boolean;
}

/**
 * GET /audit/checkpoint (qwed-verification 16.0.0, #578): a signed note of the
 * newest chained entry and how many entries there are up to it. The fields
 * beside the token repeat what it signs.
 */
export interface AuditCheckpoint {
  checkpoint: string;
  audience: string;
  head: { id: string; entry_hash: string };
  entries: number;
  /** Seconds since the epoch. */
  issued_at: number;
}

/** POST /audit/checkpoint/check (#578): whether the trail still holds a kept checkpoint, and if not why. */
export interface CheckpointCheck {
  holds: boolean;
  reason: string | null;
  /** Whether every chained entry verifies now; null when the server did not get as far as checking. */
  trail_verifies: boolean | null;
}

/**
 * GET /admin/compliance/report/soc2/{org_id}: the security activity summary
 * (#476), for a signed-in owner or admin since #485. Every value is counted
 * by the server over the last 90 days. In the server's own words, it is not
 * a SOC 2 report.
 */
export interface ActivitySummary {
  report_type: string;
  disclaimer: string;
  organization: { id: number; name: string | null; tier: string | null };
  period: { start: string; end: string; days: number };
  metrics: {
    total_verifications: number;
    security_events_detected: number;
    security_events_by_type: Record<string, number>;
    active_users: number;
    active_api_keys: number;
  };
  /** The signature and chain check of the entries in the period, as verify-trail returns it. */
  audit_trail: TrailCheck;
  generated_at: string;
}
