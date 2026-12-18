-- Earlier releases populated the usage table only when it was created.
-- Backfill known uploads for the current UTC quota window without copying
-- media, charging existing entries twice or guessing lost overwrite history.
INSERT INTO `media_upload_usage` (`id`, `user_id`, `bytes`, `created_at`)
SELECT CONCAT('legacy-screenshot:', s.`id`), s.`uploaded_by`, s.`size`, s.`created_at`
FROM `match_screenshots` AS s
LEFT JOIN `media_upload_usage` AS u ON u.`id` = CONCAT('legacy-screenshot:', s.`id`)
WHERE s.`created_at` >= UTC_DATE() AND u.`id` IS NULL;

INSERT INTO `media_upload_usage` (`id`, `user_id`, `bytes`, `created_at`)
SELECT CONCAT('legacy-video:', p.`id`), p.`author_id`, p.`size`, p.`created_at`
FROM `combat_posts` AS p
LEFT JOIN `media_upload_usage` AS u ON u.`id` = CONCAT('legacy-video:', p.`id`)
WHERE p.`created_at` >= UTC_DATE() AND u.`id` IS NULL;
