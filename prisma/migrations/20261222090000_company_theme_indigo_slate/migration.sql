-- Two more accents, so a practice with seven or eight sets of books can give
-- each one a band of its own (SPEC §3). Adding the values is a migration of
-- its own because Postgres will not let a value be added and then used in the
-- same transaction.
ALTER TYPE "CompanyTheme" ADD VALUE IF NOT EXISTS 'INDIGO';
ALTER TYPE "CompanyTheme" ADD VALUE IF NOT EXISTS 'SLATE';
