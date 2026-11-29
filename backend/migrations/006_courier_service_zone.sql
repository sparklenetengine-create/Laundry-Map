ALTER TABLE couriers
  ADD COLUMN IF NOT EXISTS service_zone TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couriers_service_zone_check'
      AND conrelid = 'public.couriers'::regclass
  ) THEN
    ALTER TABLE couriers
      ADD CONSTRAINT couriers_service_zone_check
      CHECK (service_zone IS NULL OR service_zone IN ('Karu', 'Mararaba', 'Nyanya', 'Nasarawa', 'Abuja'));
  END IF;
END
$$;
