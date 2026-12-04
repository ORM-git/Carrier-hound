#!/bin/bash
cd /workspaces/Carrier-hound
git fetch -q origin main feat/multi-retriever-union suryakant-source-patch-60
echo MAIN $(git rev-parse origin/main) OLDHEAD $(git rev-parse origin/feat/multi-retriever-union)
F=$(git ls-tree --name-only origin/suryakant-source-patch-60 | grep 'patch$' | head -1)
git show origin/suryakant-source-patch-60:$F > /tmp/p983
echo PATCHMD5 $(md5sum < /tmp/p983 | cut -c1-8)
export GIT_INDEX_FILE=/tmp/ix983
git read-tree 3cd98a2b
git apply --cached /tmp/p983 || { echo APPLYFAIL; exit 1; }
T1=$(git write-tree); unset GIT_INDEX_FILE
echo T1 $T1 GO 1322def1b853ac6e3df19266ca948f6725cfdb35
[ "$T1" = "1322def1b853ac6e3df19266ca948f6725cfdb35" ] || { echo TREEMISMATCH; exit 1; }
C1=$(git commit-tree $T1 -p 3cd98a2b -m "feat(retrieval): multi-retriever union, offline module (rebased)")
T2=$(git merge-tree --write-tree $C1 origin/main) || { echo CONFLICT; exit 1; }
C2=$(git commit-tree $T2 -p $C1 -p origin/main -m "Merge main into feat/multi-retriever-union")
git push -q --force-with-lease=feat/multi-retriever-union:$(git rev-parse origin/feat/multi-retriever-union) origin $C2:refs/heads/feat/multi-retriever-union && echo PUSHED HEAD $C2 TREE $T2
echo ALLDONE
