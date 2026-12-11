-- Six ready-to-post lessons for the existing Monday and Thursday planner.
-- The publisher accepts a deck while its source hash matches the item body.
-- A replay leaves the coach's edits to a lesson intact.
WITH library(sort_order, body, item) AS (VALUES
  (1,
   $body$The next pin on a leg extension can be a big jump. Keep the machine, seat and range the same. In an 8 to 12 rep slot, moving from 8 clean reps to 10 with the same load and effort is progress. After reaching the top of the range across the prescribed sets, try the smallest increase and build the reps again. A lower-body trial found that adding repetitions and adding weight both supported growth.$body$,
   $item${
      "key": "bb-rep-range",
      "track": "hypertrophy",
      "title": "The next pin can wait",
      "tags": ["progression","leg-training"],
      "refs": [{"label":"Plotkin et al. 2022 · Load and repetition progression","url":"https://pubmed.ncbi.nlm.nih.gov/36199287/"}],
      "story": {"type":"poll","q":"Same weight, range and effort. Eight clean reps became ten. Progress?","options":[{"label":"Yes, reps went up"},{"label":"Only if weight went up"}]},
      "deck": {
        "v": 1,
        "theme": "paper",
        "slides": [
          {"type":"cover","title":"The next pin can wait","sub":"Your leg extensions went from eight reps to ten. The stack never moved."},
          {"type":"point","title":"You already progressed","body":"The log has two ways to move. Adding reps at the same effort lets you progress between the jumps on a machine."},
          {"type":"compare","left":{"label":"Last week","text":"Eight reps with two left."},"right":{"label":"This week","text":"Ten reps with two left."}},
          {"type":"list","title":"Use the whole rep range","style":"number","items":["Work in the prescribed eight to twelve.","Keep the setup and effort steady.","Build each set toward the top."]},
          {"type":"takeaway","title":"Earn the weight jump","body":"Once all the sets reach twelve clean reps, try the smallest increase. Build your reps again from there."}
        ],
        "caption": "The weight column can stay the same for weeks if the next pin is a big jump. That's why I want reps and effort in the log too. A set of ten with two left tells me something a stack number alone can't."
      }
    }$item$::jsonb),
  (2,
   $body$Your leg press drops from twelve reps to seven. A rushed rest interval might explain part of the drop. Keep the weight, first-set effort, depth and set order steady. Next session give yourself another minute between sets. Compare set two across sessions. If reps come back with the longer rest, the timer may have limited performance. This comparison helps choose a rest time for that lift.$body$,
   $item${
      "key": "bb-rest-clock",
      "track": "hypertrophy",
      "title": "Your rest might cost you reps",
      "tags": ["rest","rep-dropoff"],
      "refs": [{"label":"Singer et al. 2024 · Inter-set rest and hypertrophy","url":"https://pubmed.ncbi.nlm.nih.gov/39205815/"}],
      "story": {"type":"poll","q":"What do you log?","options":[{"label":"Rest time","tag":"rest"},{"label":"Only load and reps","tag":"progression"}]},
      "deck": {
        "v": 1,
        "theme": "slate",
        "slides": [
          {"type":"cover","title":"Your rest might cost you reps","sub":"Twelve on the leg press. Seven on set two. Check the break before changing the weight."},
          {"type":"point","title":"Look at the timer","body":"Hurrying back under the sled can leave your legs too tired to repeat a good set."},
          {"type":"list","title":"Run it back next session","style":"number","items":["Keep the weight and depth.","Match the effort on set one.","Give yourself one extra minute between sets."]},
          {"type":"compare","left":{"label":"Reps come back","text":"Try that longer break again next time."},"right":{"label":"Still seven","text":"Check how close set one was to failure."}},
          {"type":"takeaway","title":"Write the rest beside the reps","body":"Compare the same set next week. A timer gives you one less thing to guess."}
        ],
        "caption": "I time rest because it's easy to misremember. The day somebody is waiting for the leg press, that break gets a lot shorter. Write down the time before you decide the program stopped working."
      }
    }$item$::jsonb),
  (3,
   $body$The long head of the triceps crosses the shoulder as well as the elbow. Raising the upper arm overhead lengthens it. In a trial that trained elbow extensions with each arm in a different position, the overhead side used less load yet gained more triceps muscle. Cable setup and tolerance matter. Track an overhead extension against its own previous performance.$body$,
   $item${
      "key": "bb-triceps-angle",
      "track": "hypertrophy",
      "title": "Less weight. More triceps growth.",
      "tags": ["exercise-selection","triceps"],
      "refs": [{"label":"Maeo et al. 2023 · Overhead and neutral-arm elbow extension","url":"https://pubmed.ncbi.nlm.nih.gov/35819335/"}],
      "story": {"type":"poll","q":"Which do you log?","options":[{"label":"Pushdowns","tag":"triceps"},{"label":"Both positions","tag":"exercise-selection"}]},
      "deck": {
        "v": 1,
        "theme": "red",
        "slides": [
          {"type":"cover","title":"Less weight. More triceps growth.","sub":"One extension study got that result by changing where the upper arm sat."},
          {"type":"point","title":"Your shoulder changes the stretch","body":"The long head of your triceps crosses your shoulder. Taking your arm overhead puts it at a longer length."},
          {"type":"compare","left":{"label":"Pushdown","text":"Your upper arm stays beside your ribs."},"right":{"label":"Overhead","text":"Your upper arm points up while your elbow bends."}},
          {"type":"point","title":"The lighter side grew more","body":"People trained one arm in each position. The overhead arm used less weight and gained more triceps muscle in that study."},
          {"type":"takeaway","title":"Start a fresh log entry","body":"Choose a comfortable setup. Track the overhead extension against its own starting weight and reps."}
        ],
        "caption": "Your pushdown can stay in the program. If extensions overhead feel good and you want to try them, give them their own slot and baseline. Chasing the pushdown stack on day one is how the elbows start wandering."
      }
    }$item$::jsonb),
  (4,
   $body$Reps in reserve means how many more reps you could do with the same technique. People vary in how accurately they predict this. On an occasional final isolation set already programmed to failure, call two left out loud and count the clean reps you actually complete after the call. If you got four, you underestimated what was left by two. Record the prediction and result. Use this check for that exercise.$body$,
   $item${
      "key": "bb-rir-check",
      "track": "methods",
      "title": "Two reps left. Then four.",
      "tags": ["effort","rir"],
      "refs": [{"label":"Halperin et al. 2022 · Accuracy in predicting repetitions to task failure","url":"https://pubmed.ncbi.nlm.nih.gov/34542869/"}],
      "story": {"type":"poll","q":"You called 2 reps left, did 4 more, then failed. How many were really left?","options":[{"label":"2 reps"},{"label":"4 reps"}]},
      "deck": {
        "v": 1,
        "theme": "bone",
        "slides": [
          {"type":"cover","title":"Two reps left. Then four.","sub":"You can test what your effort rating actually means on the leg curl."},
          {"type":"point","title":"Pick the right set","body":"Use a final machine set already programmed to failure. Keep the seat, range and rep standard familiar."},
          {"type":"list","title":"Make the call midset","style":"number","items":["Say when you think two reps remain.","Keep the range steady as you finish.","Count each clean rep after the call."]},
          {"type":"compare","left":{"label":"You called two","text":"You expected two more clean reps."},"right":{"label":"You got four","text":"You had two more than you thought."}},
          {"type":"takeaway","title":"Write down both numbers","body":"Use that last clean rep as a reference the next time the program calls for two in reserve."}
        ],
        "caption": "Every entry in the log says two left. Checking one planned hard set gives that number a reference point. Your estimate can be sharp on leg curls and way off on a different exercise."
      }
    }$item$::jsonb),
  (5,
   $body$Exercise order can affect performance and strength gains on the specific lift. Total growth is less clearly affected. When lateral raises matter to your block but sit after all your pressing, try them earlier on an accessory day. Keep that slot stable and compare like with like. More reps on the day you move a lift earlier give you a new baseline. They don't tell you how much muscle you've gained.$body$,
   $item${
      "key": "bb-priority-order",
      "track": "methods",
      "title": "Your weak point goes last",
      "tags": ["exercise-order","weak-points"],
      "refs": [{"label":"Nunes et al. 2021 · Exercise order, strength and hypertrophy","url":"https://pubmed.ncbi.nlm.nih.gov/32077380/"}],
      "story": {"type":"poll","q":"What comes first?","options":[{"label":"Priority lift","tag":"exercise-order"},{"label":"Same order always","tag":"weak-points"}]},
      "deck": {
        "v": 1,
        "theme": "blush",
        "slides": [
          {"type":"cover","title":"Your weak point goes last","sub":"Shoulders are the priority. Lateral raises keep getting the last five minutes."},
          {"type":"point","title":"That slot has a cost","body":"By the time you reach raises, you've done your pressing and you're watching the clock. The log reflects that slot."},
          {"type":"compare","left":{"label":"End of session","text":"Eight reps after your pressing work."},"right":{"label":"Earlier next time","text":"Ten reps while fresh. That's a new baseline."}},
          {"type":"list","title":"Give the lift a fair run","style":"number","items":["Pick an accessory day.","Move raises earlier on that day.","Keep their place steady across the block."]},
          {"type":"takeaway","title":"Compare early sets with early sets","body":"Track load, reps and form in the new slot. Moving the lift up can improve performance that same day."}
        ],
        "caption": "On a heavy bench day, bench gets first shot at my best work. On an accessory day I can give that spot to something else. Where you put a lift tells me a lot about what you're actually trying to improve."
      }
    }$item$::jsonb),
  (6,
   $body$Straps don't automatically improve a pulldown. In a small study of trained men, sets with and without straps produced similar reps and lat activation. If fingers open before you finish the pull, test grip as a limiter. Match the handle, load, rest, position in the workout and range on separate days. Compare which part gives out and how many clean reps you get. Keep grip work specific to its own goal.$body$,
   $item${
      "key": "bb-grip-test",
      "track": "methods",
      "title": "Your grip quit first",
      "tags": ["grip","back-training"],
      "refs": [{"label":"Valério et al. 2021 · Lifting straps during lat pulldowns","url":"https://pubmed.ncbi.nlm.nih.gov/31198105/"}],
      "story": {"type":"poll","q":"What ends your set?","options":[{"label":"Grip opens","tag":"grip"},{"label":"Pull stalls","tag":"back-training"}]},
      "deck": {
        "v": 1,
        "theme": "paper",
        "slides": [
          {"type":"cover","title":"Your grip quit first","sub":"Watch what happens to your hands on the last pulldown."},
          {"type":"compare","left":{"label":"Fingers open","text":"The handle starts sliding while you can still pull."},"right":{"label":"Pull stalls","text":"Your hands stay closed. The handle stops moving."}},
          {"type":"point","title":"Straps can test that guess","body":"A small pulldown study found similar reps with and without straps. Your reason for using them matters."},
          {"type":"list","title":"Compare two sessions","style":"number","items":["Keep the handle, weight and rest.","Use straps in one session.","Record clean reps and what stopped you."]},
          {"type":"takeaway","title":"Let the result pick the setup","body":"If grip keeps ending back work early and straps buy clean reps, use them there. Train grip separately when it matters."}
        ],
        "caption": "I'd ask what made you put the handle down. A forearm pump alone tells me very little. If your fingers held and the last pull stalled halfway, changing the thing around your wrist might buy you nothing."
      }
    }$item$::jsonb)
)
INSERT INTO public.community_series_items (series, mentor, sort_order, body, data)
SELECT 'lesson', item->>'track', sort_order, body,
       jsonb_set(item, '{deck,src}', to_jsonb(encode(sha256(convert_to(body, 'UTF8')), 'hex')))
  FROM library
ON CONFLICT ((data->>'key')) WHERE series = 'lesson' DO NOTHING;
