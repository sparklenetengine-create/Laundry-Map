ALTER TABLE couriers
  DROP CONSTRAINT IF EXISTS couriers_service_zone_check;

ALTER TABLE couriers
  ADD CONSTRAINT couriers_service_zone_check
  CHECK (service_zone IS NULL OR service_zone IN (
    'Karu', 'Mararaba', 'Nyanya', 'Lugbe', 'Utako',
    'Garki', 'Wuse', 'Maitama', 'Kubwa', 'Gwarinpa',
    'Nasarawa', 'Abuja'
  ));
