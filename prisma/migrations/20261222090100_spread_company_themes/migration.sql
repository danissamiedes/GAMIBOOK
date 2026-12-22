-- Give every book in an organization its own accent.
--
-- The shell paints its header in the company's accent, which only tells you
-- which book is open if the books differ. Companies created before the accent
-- existed all sat on the default, so the header was the same grey-blue
-- everywhere and the colour said nothing.
--
-- Only duplicates move, oldest keeps what it has: a colour somebody chose on
-- purpose is left alone unless a second book is already wearing it, and then
-- it is the later book that changes.
WITH ranked AS (
  SELECT
    id,
    theme,
    row_number() OVER (
      PARTITION BY "organizationId", theme ORDER BY "createdAt", id
    ) AS copy,
    row_number() OVER (
      PARTITION BY "organizationId" ORDER BY "createdAt", id
    ) AS seat
  FROM "Company"
),
palette AS (
  SELECT * FROM (VALUES
    (1, 'BLUE'), (2, 'GREEN'), (3, 'PINK'), (4, 'VIOLET'),
    (5, 'TEAL'), (6, 'AMBER'), (7, 'INDIGO'), (8, 'SLATE')
  ) AS t(seat, theme)
)
UPDATE "Company" AS c
SET theme = palette.theme::"CompanyTheme"
FROM ranked
JOIN palette ON palette.seat = ((ranked.seat - 1) % 8) + 1
WHERE c.id = ranked.id
  -- Untouched unless it is wearing a colour an older book in the same
  -- organization already wears.
  AND ranked.copy > 1
  AND c.theme <> palette.theme::"CompanyTheme";
