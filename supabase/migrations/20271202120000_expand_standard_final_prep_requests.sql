-- Expand only exact, uncustomized standard final prep requests. Keep all existing
-- question IDs and answers, including historical warm-up media. Idempotent.
-- Run once the expandable athlete renderer is deployed.
do $$
declare
  target record;
  exercise_name text;
  source_item text;
  slot integer;
  next_order integer;
  slot_id text;
  new_title text;
begin
  for target in
    select f.id from public.nf_forms f
    where f.title='Final Prep Lift Review'
      and f.settings->'lift_request'='true'::jsonb
      and coalesce(f.settings->'dynamic_final_prep','false'::jsonb) <> 'true'::jsonb
      and btrim(f.description) in (
        E'Please share your 3 heaviest completed lifts from this prep and your last warm-up before your heaviest lift.\n\nInclude the video, weight and RPE for each.\n\nTry to fill out as much as you can. You can submit an incomplete form and come back to finish it anytime.',
        'Share your three heaviest successfully completed lifts from this competition prep, ranked by weight (not RPE), for each exercise. Choose three separate lifts and include the final warm-up before your heaviest lift. This helps your coach review technique, strength and potential competition attempts.',
        'Share your 3 heaviest completed lifts for each exercise from this prep, in any order. Add weight, RPE and video where possible. Fill in as much as you can.'
      )
      and not exists (
        select 1 from public.nf_questions q where q.form_id=f.id and q.archived_at is null
        and (q.required or q.conditional_logic<>'{}'::jsonb or
          (q.question_type='info' and nullif(btrim(q.help_text),'') is not null) or
          q.validation->'lift_request'->>'item_id' is null)
      )
      and (select count(*) from public.nf_questions q where q.form_id=f.id and q.archived_at is null) in (63,84)
      and not exists (
        select 1 from (values ('Squat'),('Bench Press'),('Deadlift')) e(name)
        where not (
          (select array_agg(distinct q.validation->'lift_request'->>'title' order by q.validation->'lift_request'->>'title')
           from public.nf_questions q where q.form_id=f.id and q.archived_at is null and q.validation->'lift_request'->>'exercise'=e.name)
          in (array['2nd heaviest lift','3rd heaviest lift','Final warm-up before heaviest lift','Heaviest lift'],
              array['1st heaviest of prep','2nd heaviest of prep','3rd heaviest of prep','Last warm-up'],
              array['Lift 1','Lift 2','Lift 3'])
        ) or not exists (select 1 from public.nf_questions q where q.form_id=f.id and q.archived_at is null and q.validation->'lift_request'->>'exercise'=e.name)
      )
      and not exists (
        select 1 from public.nf_questions q where q.form_id=f.id and q.archived_at is null
        group by q.validation->'lift_request'->>'item_id'
        having count(*)<>7 or count(distinct q.validation->'lift_request'->>'field')<>7
      )
    for update
  loop
    select coalesce(max(order_index),-1)+1 into next_order from public.nf_questions where form_id=target.id;
    foreach exercise_name in array array['Squat','Bench Press','Deadlift'] loop
      select q.validation->'lift_request'->>'item_id' into strict source_item
      from public.nf_questions q
      where q.form_id=target.id and q.archived_at is null
        and q.validation->'lift_request'->>'exercise'=exercise_name
        and q.validation->'lift_request'->>'title' in ('Heaviest lift','1st heaviest of prep','Lift 1')
        and q.validation->'lift_request'->>'field'='heading';
      for slot in 4..12 loop
        slot_id:=gen_random_uuid()::text;
        new_title:='Lift '||slot;
        insert into public.nf_questions(form_id,order_index,question_type,label,help_text,required,options,validation,conditional_logic)
        select target.id, next_order+(row_number() over(order by q.order_index)-1)::integer,
          q.question_type,
          replace(q.label,exercise_name||' · '||(q.validation->'lift_request'->>'title'),exercise_name||' · '||new_title),
          q.help_text,false,q.options,
          q.validation || jsonb_build_object('lift_request',(q.validation->'lift_request') || jsonb_build_object('item_id',slot_id,'title',new_title)),
          q.conditional_logic
        from public.nf_questions q
        where q.form_id=target.id and q.archived_at is null and q.validation->'lift_request'->>'item_id'=source_item;
        next_order:=next_order+7;
      end loop;
    end loop;
    update public.nf_forms set settings=settings||'{"dynamic_final_prep":true}'::jsonb,
      description='Share at least one recent heavy set for each lift if possible. Singles and rep sets are welcome. Add more if you think they’ll give your coach a better idea of how you lift. Include weight, reps, RPE and video where possible.'
      where id=target.id;
  end loop;
end $$;
