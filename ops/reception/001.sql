-- Hors migrations automatiques. Exécuter uniquement sur base jetable pour la recette.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE SCHEMA mg_reception;
REVOKE ALL ON SCHEMA mg_reception FROM PUBLIC;
CREATE TABLE mg_reception.source_box(
 client text PRIMARY KEY REFERENCES public."User"(id), box text NOT NULL,
 provider text NOT NULL CHECK(provider IN ('google','microsoft')), account text NOT NULL,
 folder text NOT NULL, companies jsonb NOT NULL CHECK(jsonb_array_length(companies)>0),
 actor text NOT NULL CHECK(actor=client), contacts jsonb NOT NULL,
 enabled boolean NOT NULL DEFAULT false, last_complete timestamptz,
 UNIQUE(client,box), UNIQUE(provider,account));
CREATE TABLE mg_reception.receipt(
 client text,box text,digest text CHECK(digest ~ '^[0-9a-f]{64}$'),
 bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 4100000),
 doc jsonb, controls jsonb NOT NULL DEFAULT '[]', PRIMARY KEY(client,box,digest),
 FOREIGN KEY(client,box) REFERENCES mg_reception.source_box(client,box));
CREATE TABLE mg_reception.origin(
 client text,box text,digest text,message text,stamp text,
 sender text NOT NULL,verified boolean NOT NULL,actor text NOT NULL,
 position_no smallint NOT NULL CHECK(position_no BETWEEN 1 AND 20), repeated boolean NOT NULL,
 seen timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(client,box,digest,message,stamp,sender,verified,position_no),
 FOREIGN KEY(client,box,digest) REFERENCES mg_reception.receipt(client,box,digest));
CREATE INDEX origin_message ON mg_reception.origin(client,box,message);
CREATE TABLE mg_reception.assignment(
 client text,box text,digest text,society text NOT NULL REFERENCES public."Society"(id),
 actor text NOT NULL CHECK(actor=client), reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 240),
 decided timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(client,box,digest),
 FOREIGN KEY(client,box,digest) REFERENCES mg_reception.receipt(client,box,digest));
CREATE TABLE mg_reception.filing(
 client text,box text,digest text,revision text,actor text NOT NULL CHECK(actor=client),
 target text NOT NULL,proof text NOT NULL CHECK(length(trim(proof)) BETWEEN 5 AND 160),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 240),decided timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(client,box,digest,revision),
 FOREIGN KEY(client,box,digest) REFERENCES mg_reception.receipt(client,box,digest));
ALTER TABLE mg_reception.filing ENABLE ROW LEVEL SECURITY;
ALTER TABLE mg_reception.source_box ENABLE ROW LEVEL SECURITY;
ALTER TABLE mg_reception.receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE mg_reception.origin ENABLE ROW LEVEL SECURITY;
ALTER TABLE mg_reception.assignment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA mg_reception FROM PUBLIC;
COMMIT;
