#!/bin/bash
cd /workspaces/Carrier-hound
git fetch -q origin main
M=$(git rev-parse origin/main); echo MAIN $M
mk() { n=$1; br=$2; go=$3; msg=$4
  export GIT_INDEX_FILE=/tmp/ix$n
  B=origin/suryakant-source-patch-$n
  F=$(git ls-tree --name-only $B | grep 'patch$' | head -1)
  git show $B:$F > /tmp/p$n
  git read-tree origin/main
  git apply --cached /tmp/p$n || { echo APPLYFAIL $n; unset GIT_INDEX_FILE; return; }
  T=$(git write-tree)
  unset GIT_INDEX_FILE
  echo $n $F md5 $(md5sum < /tmp/p$n | cut -c1-8) TREE $T GO $go
  if [ "$T" = "$go" ]; then
    C=$(git commit-tree $T -p origin/main -m "$msg")
    git push -q origin $C:refs/heads/$br && echo PUSHED $br $C
  else echo TREEMISMATCH $n; fi
}
mk 55 cm/option-ab-v3 bc0caef4f31ebd10038ec2ce4229e127c068a228 "feat(search): continuation pool client path (option A+B v3, flag OFF)"
mk 56 cm/baseline-reasons 7bffec73e1c5738de61b0c56011c468c87c093e3 "chore(security): audit baseline reasons"
mk 57 cm/board-self-heal 44ac7fe8417a6c3a59ee83896ee64749732e1871 "feat(scraper): board self-heal (flag OFF)"
echo ALLDONE
