export const MIGRATION_002_ID = '002_menu_enhancements';

export const MIGRATION_002_SQL = `
ALTER TABLE food_categories ADD COLUMN image_url TEXT;

ALTER TABLE menu_items ADD COLUMN prep_time_minutes INTEGER NOT NULL DEFAULT 15 CHECK (prep_time_minutes >= 0);
ALTER TABLE menu_items ADD COLUMN spice_enabled INTEGER NOT NULL DEFAULT 1 CHECK (spice_enabled IN (0, 1));
ALTER TABLE menu_items ADD COLUMN allowed_spice_levels TEXT NOT NULL DEFAULT '["MILD","MEDIUM","HOT"]';

ALTER TABLE menu_item_addons ADD COLUMN group_name_en TEXT NOT NULL DEFAULT 'Add-ons';
ALTER TABLE menu_item_addons ADD COLUMN group_name_ne TEXT NOT NULL DEFAULT 'थप सामग्री';
`;
