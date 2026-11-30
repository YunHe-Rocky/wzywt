-- Keep the saved player records. Only reopen unfinished confirmations which
-- cannot be submitted, so managers can supply the missing evidence.
UPDATE internal_matches
SET status = 'DRAFT',
    active_recognition_id = NULL,
    record_revision = record_revision + 1,
    updated_at = CURRENT_TIMESTAMP
WHERE status = 'CONFIRMED'
  AND (SELECT COUNT(*) FROM match_screenshots s
       WHERE s.match_id = internal_matches.id
         AND s.type IN ('DATA', 'OUTPUT', 'SURVIVAL', 'DEVELOPMENT', 'KDA', 'TEAM')) < 6;

-- Once all six screenshots exist, a live OCR job can finish as usual.
-- A terminal job left in active_recognition_id must not block its replacement.
UPDATE internal_matches
SET status = 'UPLOADED',
    active_recognition_id = (SELECT r.id FROM match_recognitions r
                             WHERE r.id = internal_matches.active_recognition_id
                               AND r.match_id = internal_matches.id
                               AND r.evidence_revision = internal_matches.evidence_revision
                               AND r.status IN ('QUEUED', 'RUNNING')),
    record_revision = record_revision + 1,
    updated_at = CURRENT_TIMESTAMP
WHERE status = 'CONFIRMED'
  AND (consistency_status NOT IN ('PASS', 'WARNING')
       OR COALESCE((SELECT r.status = 'COMPLETED' AND r.evidence_revision = internal_matches.evidence_revision
                    FROM match_recognitions r WHERE r.match_id = internal_matches.id
                    ORDER BY r.created_at DESC, r.id DESC LIMIT 1), FALSE) = FALSE);
