INSERT INTO products (sku, name, price_cents, stock) VALUES
  ('CEM-01', 'Cemento Portland Tipo I (bolsa de 42.5 kg)', 2850, 10),
  ('FIE-01', 'Fierro corrugado 1/2" x 9 m', 3200, 10),
  ('CLA-01', 'Clavo de acero 2" (caja de 1 kg)', 990, 10),
  ('PIN-01', 'Pintura látex blanca (1 galón)', 4500, 5),
  ('BRO-01', 'Brocha 2" de cerda sintética', 850, 5),
  ('TAL-01', 'Taladro percutor Truper 1/2" 710 W', 18900, 3),
  ('CIN-01', 'Cinta métrica de 5 m', 1700, 8),
  ('LLA-01', 'Llave Stillson 14" ajustable', 4600, 1),
  ('GUA-01', 'Guantes de seguridad de nitrilo (par)', 1150, 1),
  ('FOC-01', 'Foco LED 12 W E27 (luz fría)', 790, 4)
ON DUPLICATE KEY UPDATE sku = products.sku;
