import crypto from 'node:crypto';

/** Write an admin action to the audit log (FR-ADM-09). */
export async function audit(db, actor, action, { targetType, targetId, targetLabel, details } = {}) {
  await db.run(
    `INSERT INTO audit_log (id, actor_id, actor_username, action, target_type, target_id, target_label, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      actor?.id ?? null,
      actor?.username ?? null,
      action,
      targetType ?? null,
      targetId ?? null,
      targetLabel ?? null,
      details ? JSON.stringify(details) : null,
      Date.now(),
    ],
  );
}
