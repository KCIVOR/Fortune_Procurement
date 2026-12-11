-- Disposable fixture database ONLY. Every assertion runs as authenticated where relevant.
BEGIN;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',md5('warehouse'),false);
DO $$BEGIN
  BEGIN
    INSERT INTO public.pr2_requests(id,pr1_id,prepared_by_id,generated_by,prepared_by_position_snapshot,prepared_by_name_snapshot)
    VALUES(md5('blank')::uuid,md5('pr1')::uuid,auth.uid(),auth.uid(),'Warehouse Staff','   ');
    RAISE EXCEPTION 'ASSERT: blank insert allowed';
  EXCEPTION WHEN check_violation THEN NULL; END;
END$$;
DO $$BEGIN
 BEGIN
  INSERT INTO public.pr2_requests(id,pr1_id,prepared_by_id,generated_by,prepared_by_position_snapshot,prepared_by_name_snapshot)
  VALUES(md5('forged-origin')::uuid,md5('pr1')::uuid,auth.uid(),auth.uid(),'Planning Staff','Actual');
  RAISE EXCEPTION 'ASSERT: warehouse origin spoofed at creation';
 EXCEPTION WHEN check_violation THEN NULL; END;
END$$;
INSERT INTO public.pr2_requests(id,pr1_id,prepared_by_id,generated_by,prepared_by_position_snapshot,prepared_by_name_snapshot)
VALUES(md5('custom')::uuid,md5('pr1')::uuid,auth.uid(),auth.uid(),'Warehouse Staff','  Actual Preparer  ');
DO $$BEGIN
 IF (SELECT prepared_by_name_snapshot FROM public.pr2_requests WHERE id=md5('custom')::uuid) <> 'Actual Preparer' THEN RAISE EXCEPTION 'ASSERT: trim'; END IF;
END$$;
UPDATE public.pr2_requests SET prepared_by_name_snapshot='Corrected' WHERE id=md5('custom')::uuid;
INSERT INTO public.approval_instances(document_id,document_type,started_by) VALUES(md5('custom')::uuid,'PR2',auth.uid());
DO $$BEGIN
 BEGIN
  UPDATE public.pr2_requests SET prepared_by_name_snapshot='Replacement' WHERE id=md5('custom')::uuid;
  RAISE EXCEPTION 'ASSERT: historical draft renamed';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN
  UPDATE public.pr2_requests SET prepared_by_name_snapshot='Replacement',pr1_id=null,prepared_by_position_snapshot='Planning Staff' WHERE id=md5('custom')::uuid;
  RAISE EXCEPTION 'ASSERT: origin bypass';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN
  UPDATE public.approval_instances SET document_id=md5('elsewhere')::uuid WHERE document_id=md5('custom')::uuid;
  RAISE EXCEPTION 'ASSERT: detached history';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END$$;
UPDATE public.pr2_requests SET status='revision_requested',remarks='unrelated update' WHERE id=md5('custom')::uuid;
INSERT INTO public.pr2_requests_archive SELECT * FROM public.pr2_requests WHERE id=md5('custom')::uuid;
DO $$BEGIN
 BEGIN
  UPDATE public.pr2_requests_archive SET prepared_by_name_snapshot='Archive replacement' WHERE id=md5('custom')::uuid;
  RAISE EXCEPTION 'ASSERT: archive renamed';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END$$;
UPDATE public.pr2_requests_archive SET remarks='archive unrelated update' WHERE id=md5('custom')::uuid;
-- Role changes after creation do not remove the saved origin/history.
RESET ROLE;
UPDATE public.profiles SET role_id=md5('employee-role')::uuid WHERE id=md5('warehouse')::uuid;
SET ROLE authenticated;
DO $$BEGIN
 BEGIN
  UPDATE public.pr2_requests SET prepared_by_name_snapshot='After role change' WHERE id=md5('custom')::uuid;
  RAISE EXCEPTION 'ASSERT: current role bypass';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END$$;
RESET ROLE;
-- Legacy blank values are not backfilled and unrelated updates remain possible.
UPDATE public.pr2_requests SET remarks='legacy unchanged' WHERE id=md5('legacy')::uuid;
SET ROLE authenticated;
DO $$BEGIN
 BEGIN
  INSERT INTO public.approval_instances(document_id,document_type,started_by) VALUES(md5('legacy')::uuid,'PR2',auth.uid());
  RAISE EXCEPTION 'ASSERT: blank first submission';
 EXCEPTION WHEN check_violation THEN NULL; END;
END$$;
-- Native Planning identity is outside this guard.
INSERT INTO public.pr2_requests(id,pr1_id,prepared_by_position_snapshot,prepared_by_name_snapshot) VALUES(md5('planning')::uuid,null,'Planning Staff','Planning Original');
UPDATE public.pr2_requests SET prepared_by_name_snapshot='Planning Updated' WHERE id=md5('planning')::uuid;
ROLLBACK;
