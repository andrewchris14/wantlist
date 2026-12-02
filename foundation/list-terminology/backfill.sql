UPDATE records
SET content_json = json_insert(content_json, '$.non_card_items', json(COALESCE(
  (SELECT json_type(public_json, '$.non_card_items') FROM public_records WHERE record_id = records.id),
  json(CASE WHEN CASE WHEN json_extract(COALESCE((SELECT public_json FROM public_records WHERE record_id = records.id), content_json), '$.display_category') IS NOT NULL AND json_extract(COALESCE((SELECT public_json FROM public_records WHERE record_id = records.id), content_json), '$.display_category') <> ''
    THEN json_extract(COALESCE((SELECT public_json FROM public_records WHERE record_id = records.id), content_json), '$.display_category') IN ('Eau Claire Players', 'Milwaukee 8x10 List', 'Brewers Bobblehead Wantlist')
    ELSE id IN ('display-brewers-bobblehead-wantlist', 'display-eau-claire-players', 'display-milwaukee-8x10-list', 'p3029-l001', 'p3032-l001', 'p3035-l001', 'p3038-l001', 'p3041-l001', 'p3044-l001', 'p3047-l001', 'p3052-l001', 'p3055-l001', 'p3059-l001', 'p3062-l001', 'p3066-l001', 'p3069-l001', 'p3072-l001', 'p3076-l001', 'p3080-l001', 'p3086-l001', 'p3089-l001', 'p3092-l001', 'p3096-l001', 'p3099-l001', 'p3103-l001', 'p3106-l001', 'p3109-l001', 'p3112-l001', 'p3117-l001', 'p3128-l001', 'p3380-l001') END THEN 'true' ELSE 'false' END)
)))
WHERE json_type(content_json, '$.non_card_items') IS NULL;

UPDATE public_records
SET public_json = json_insert(public_json, '$.non_card_items', json(CASE WHEN CASE WHEN json_extract(public_json, '$.display_category') IS NOT NULL AND json_extract(public_json, '$.display_category') <> ''
    THEN json_extract(public_json, '$.display_category') IN ('Eau Claire Players', 'Milwaukee 8x10 List', 'Brewers Bobblehead Wantlist')
    ELSE record_id IN ('display-brewers-bobblehead-wantlist', 'display-eau-claire-players', 'display-milwaukee-8x10-list', 'p3029-l001', 'p3032-l001', 'p3035-l001', 'p3038-l001', 'p3041-l001', 'p3044-l001', 'p3047-l001', 'p3052-l001', 'p3055-l001', 'p3059-l001', 'p3062-l001', 'p3066-l001', 'p3069-l001', 'p3072-l001', 'p3076-l001', 'p3080-l001', 'p3086-l001', 'p3089-l001', 'p3092-l001', 'p3096-l001', 'p3099-l001', 'p3103-l001', 'p3106-l001', 'p3109-l001', 'p3112-l001', 'p3117-l001', 'p3128-l001', 'p3380-l001') END THEN 'true' ELSE 'false' END))
WHERE json_type(public_json, '$.non_card_items') IS NULL;
