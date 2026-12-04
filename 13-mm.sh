#!/bin/bash
cd /workspaces/Carrier-hound
git fetch -q origin main cm/option-ab-v3 cm/baseline-reasons cm/board-self-heal
echo MAIN $(git rev-parse origin/main)
for br in "$@"; do
  T=$(git merge-tree --write-tree origin/$br origin/main) || { echo CONFLICT $br; continue; }
  C=$(git commit-tree $T -p origin/$br -p origin/main -m "Merge main into $br")
  git push -q origin $C:refs/heads/$br && echo PUSHED $br HEAD $C TREE $T
done
echo ALLDONE
