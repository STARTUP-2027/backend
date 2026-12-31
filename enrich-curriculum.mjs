// Run from backend with node enrich-curriculum.mjs [--apply]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import dotenv from 'dotenv'
import pg from 'pg'

const args = process.argv.slice(2)
const apply = args.length === 1 && args[0] === '--apply'
assert(!args.length || apply, 'Only --apply is accepted. No arguments means read-only.')
const file = name => new URL(name, import.meta.url)
dotenv.config({path:file('.env')})
assert(process.env.DATABASE_URL, 'Set DATABASE_URL explicitly or in backend/.env')
const titles = JSON.parse(readFileSync(file('curriculum-titles.json'), 'utf8'))
const courses = readFileSync(file('curriculum.txt'), 'utf8').trim().split(/\r?\n/)
assert.equal(courses.length, 20)

// Catalog indices are checked against both the lesson and its saved walkthrough.
const lessons = new Map()
const bank = `0 309 409 313 420|Subset totals|Each weight shifts reachable sums by its value. Count paths instead of marking reachability when different choices matter.|nS for n items and sum range S|Scan downward or one item can fund its own reuse. Zero doubles counts.
1 368|Wavefronts|Seed every source at distance zero. The first wave entering a cell takes the shortest available route.|RC on an R by C grid|Mark on enqueue to prevent duplicate arrivals. Walls block propagation.
2 176 175 276|Reachable frontier|Compress a breadth layer into its farthest endpoint. All intervals starting within reach compete to extend the next layer.|n with starts bucketed|Commit only at the old boundary. No extension before the goal means failure.
3 10 11 296 4 274|Endpoint exchange|Sort by finish. The earliest finish leaves maximal room for the next activity. For balloons that endpoint hits every remaining interval covering it.|n log n for sorting|Closed balloons touching at one point share an arrow. Compatible activities may start at the previous finish.
5 7 429|Ordered sums|Sort values if necessary and fix all but two positions. A sum below target rules out the smaller endpoint with every remaining partner.|n^(k−1) for k terms on sorted data|Skip equal anchors at the same depth only. Preserve original indices if requested.
6 247 278 279 53|Concurrent demand|Sweep starts and finishes in time order. Add the entering load and subtract departures. Peak active load determines capacity.|n log n for sorting|Process departures first for half-open trips and arrivals first for inclusive platforms.
8 144|Fuel balance|A negative segment rules out every start since the last reset because each skipped prefix had nonnegative balance.|n with one balance scan|Check total fuel too. A viable suffix may fail after wrapping.
9 286 299 337 84 431|Component merging|Union endpoints sharing a connection. Equal roots mean the new undirected edge is redundant. Each successful union reduces component count by one.|(V+E) α(V) with ranked union and compression|Include isolated vertices. For stones count components containing stones only.
12 159 211 351 381|Prefix paths|Each trie edge consumes one letter. Terminal marks distinguish stored words from partial prefixes. A wildcard explores all matching children.|L to build for L letters, query proportional to visited nodes plus output|A shared path alone does not certify a word. Shortest roots stop at the first terminal.
13 14|Carry propagation|Process least significant digits first. Each total emits its remainder modulo ten and passes its quotient to the next column.|n+m for two digit lists|Reverse traversal for forward order. A final carry needs a new digit.
15 16 218|Spacing feasibility|Place each next item at the earliest legal position. This leaves maximal space for later placements. Larger separation can only hurt.|n log n + n log(D+1) for span D|Seek the last feasible gap. Use an upper midpoint when retaining the left bound.
17 91 92 123 186|Dependency order|An indegree counts unresolved prerequisites. Release outgoing edges once the last prerequisite clears. Propagate any path scores before releasing the successor.|V+E for fixed alphabet and adjacency lists|Unprocessed vertices can depend on a cycle. In alien order only the first mismatch contributes an edge.
18 109 134 426|Intermediate vertices|Allow vertex k as a new waypoint. Compare the old route with i to k plus k to j. Reachability uses OR of the old answer and both legs together.|V³ for V vertices|Keep k outermost. A negative diagonal signals a negative cycle.
19 335 318 437 447 448|Path-local state|Extend one legal neighbor at a time. Mark cells on entry and undo on return so sibling routes can reuse them.|b^d search nodes for branching b and depth d per start, plus path copies|Global visited flags erase distinct paths. Check any required coverage before accepting the exit.
20 432|Recursive shapes|Choose a root split and pair every left shape with every right shape. Full trees require odd nonempty child sizes at internal nodes.|nT to materialize T size-n trees with cached subshapes|An empty subtree contributes one choice in BST generation. Full binary trees use a leaf as base.
21 52 401|Contiguous allocation|For a fixed cap pack each block as far as possible. No legal first block can end later. Repeating minimizes block count.|n log(S+1) for total load S|Start at the largest item. Sorting would change which groups are contiguous.
22 57 297 398 90 328|Bit positions|Mask a position with one shifted bit. Clearing the lowest set bit with x AND (x−1) removes exactly one contribution to population count.|w per word of w bits by scanning, plus sorting if ranking|Zero has no set bit. For alternation compare adjacent bits only inside the significant width.
23 48|Low links|A DFS subtree reports the earliest ancestor reachable by a back edge. A child unable to reach the parent or higher exposes a bridge.|V+E with adjacency lists|Equality protects the edge but can still expose a cut vertex. A DFS root needs two children to be a cut vertex.
24|Collision frontier|Only a right mover followed by a left mover can collide. A surviving incoming body may expose another collision.|n since each body pops once|Equal sizes destroy both. Stop when the incoming body disappears.
25 40 43 44 190 324 93 242 271|Level boundaries|Freeze the queue length before processing a level. Its endpoints give side views and its size supplies the average denominator.|n with a deque, space proportional to peak width|Keep children out of the current level. Positional width includes holes and minimum depth requires a leaf.
26|Erase debt|Scan backward. Each backspace adds one pending deletion and each erased letter pays one unit.|n+m for two texts|Track debts separately. Leading backspaces cannot delete future letters.
27 110 230 215|Height summaries|Postorder returns one plus the larger child height. Comparing both heights reveals imbalance and their sum measures a path through the node in edges.|n with one return per node|Do not recompute heights per ancestor. Keep edge and node units consistent.
28 29 118 96 372|Stack frames|Store pending context until an operator or closing delimiter completes a subexpression. Reduce inner results before resuming the saved outer state.|n for single-pass reductions, plus copied characters for decoding|The first popped operand is the right one. Parse multi-digit tokens as a unit.
30 31 32 33 34 35|Trading states|Separate cash from the value while holding one share. A buy spends cash and a sale realizes the price. Track completed sales when capped.|nk for k allowed sales or n for constant states|Read previous-day states. Charge a fee once and delay repurchase through cooldown.
36 37 54 86 125 126 140 380|Insertion boundaries|Lower bound finds the first entry at least the key. Upper bound advances across equals. Their difference counts matches.|log(n+1) by halving|The end sentinel is legal. Check equality before reporting a found index.
38 161 184 77 78 336|Inorder stream|Suspend ancestors while descending left. Visit the node before its right branch. BST values then arrive in sorted order, reversed for greater sums.|n for a full traversal with height h stack space|Save remaining links before rewiring. A general binary tree has no sorted guarantee.
39|Coverage states|A child needing coverage forces a camera at its parent in a bottom-up greedy pass. That placement also covers siblings and the grandparent.|n by postorder|Treat null children as covered and check the root after traversal.
41 231|Branch gains|Discard negative child gains. A complete path may join two gains through a node but only one arm can extend upward.|n by postorder|Initialize the best from a real node so all-negative trees cannot select an empty path.
42 330 325 47 137|Visit order|Preorder emits on entry and postorder on return. An explicit stack pushes right before left for left-first preorder.|n with one visit per node|Save child links before flattening. Boundary traversal must emit each leaf once.
45 415|Subset parity|For each present bit toggle membership of one item carrying it. This pairs subsets with opposite XOR bits so half contribute.|n word operations via bitwise OR and a power of two|Handle empty input separately and check numeric width before scaling.
46 425 443|Horizontal distance|Assign left and right children columns one lower and higher. Group by column and compare depths for top or bottom views.|n log n with sorting|Equal coordinates need the specified tie order. Traversal order and value order can differ.
49 223 253 262 270 117|Interval splits|Cache results by endpoints. Choosing the final operation fixes the two independent subintervals. Combine their costs or multiply compatible truth counts.|n³ for n² intervals and n splits with constant-time combines|Use the original outside neighbors for the last balloon. Restrict splits when merge arity demands it.
50 51|Directional constraints|A rising run sets a minimum from the left. A reverse scan imposes the other minimum. Taking their maximum satisfies both.|n for two passes|Equal ratings impose no strict increase. Adding the bounds double counts.
55 56 290|Relaxation rounds|Round i computes best costs with at most i edges by extending previous routes one edge. A further improvement after V−1 edges reveals a reachable negative cycle.|rE edge inspections for r rounds|Copy prior distances for bounded flights. K intermediate stops allow K+1 edges.
58 303 304 305 439 440|Mirrored positions|Compare inward from both ends. A mismatch rules out a palindrome unless a permitted deletion removes one of those two endpoints.|n even with two single-deletion checks|Apply normalization only when required. A linked list needs reverse access to its second half.
59 114 232 272 277 434 435 436|Grid states|Order cells so predecessors are final. Sum incoming counts for paths or select the best predecessor for cost. Health requirements propagate backward. Two simultaneous walkers need a shared step and two rows.|RC for single-cell states or n³ for paired walkers on a square|Use zero for blocked counts and infinity for unreachable minimum costs. Shared rewards count once.
60 121 149 150|Rolling recurrence|Two prior totals suffice when the final decision spans one or two positions. For robbery compare skipping with taking plus the two-back best.|n with two rolling values|Save both old totals before shifting. Counting alternatives adds them while optimization takes a maximum.
61 81|Identity mapping|Register each original object with its copy before following outgoing pointers. Revisiting an object then reuses the existing clone.|V+E for vertices and links|Equal values need not mean identical objects. Early registration breaks recursive cycles.
62 102 160 166 167 214 376 377 442|Ordered branches|Each BST comparison narrows an allowed interval. A descent can retain the closest candidate or last larger ancestor. Validation carries both bounds down both branches.|h for a descent of height h, n for validation|Checking only direct children misses violations inherited from grandparents. Deletion must preserve both subtrees.
63 64 67|Amount transitions|Subtract one denomination to obtain a smaller amount. Minimize one plus the prior cost or add prior counts for alternative endings.|nA for n denominations and target A|Seed one empty construction for counting. Coin-first loops count combinations while amount-first counts orders.
65 66 145 410 411 88|Subset branches|Each recursion level selects the next index in increasing order. Keeping the index allows reuse and advancing consumes it.|2^n leaves for single use or up to n^d for reuse to depth d, plus output|Skip equal siblings only for unique output. Sum pruning needs nonnegative remaining values.
68 251 267 269|Optimal merging|Each item pays its weight once per ancestor in the merge tree. Put the two smallest at deepest sibling positions and reinsert their sum.|n log n using a min heap|Add every intermediate merge to cost. This exchange assumes unrestricted pairing.
69 444 445|Word boundaries|A reachable prefix extends along dictionary matches. Cache by start index and retain all valid successors when enumerating sentences.|nL trie steps for maximum word length L, plus enumeration which may be exponential|For concatenated words exclude a one-piece self match. Empty suffix has one completion.
70 71 72 73 80 79|Subtree ranges|Preorder starts with the root and postorder ends with it. An inorder index fixes subtree sizes. Sorted data permits a midpoint split for balance.|n with index ranges and constant-time pivot lookup|Preorder plus postorder can leave a single child ambiguous. Avoid repeated slicing.
74 427|Limiting walls|Water height cannot exceed the shorter boundary. For container area shrinking width while retaining that shorter side cannot improve area. Trapped volume uses maxima on both sides.|n with two pointers|Area spans a width while trapped water subtracts each interior height separately.
75 135 285 386 387 388 433 219|Multiplicity|A frequency table distinguishes absent, repeated and singleton values. XOR cancels pairs but triples require counts modulo three or explicit frequencies.|n expected with hashing before output sorting|Check the promised multiplicity. A majority must exceed half and two singletons can cancel individual bits.
76 87 405 406 317|Prefix differences|A segment ending at prefix P has sum K when an earlier prefix equals P−K. Equal residues give divisible differences.|n expected with a hash table|Seed the empty prefix. Enforce minimum length with earliest indices and undo branch counts on tree exit.
82|Run encoding|Read maximal equal runs and emit the count followed by the symbol. The completed text becomes the next input.|total characters across generated terms|Flush the last run and keep multi-digit counts intact.
83|Complete levels|Equal extreme heights certify a perfect subtree under completeness. Count it immediately and recurse only into incomplete parts.|log²(n+1) using height scans|The shortcut fails on arbitrary sparse trees.
85 122 142 143 205 206 207 208 209 226 321 407 284 412|Window counts|Maintain incoming and outgoing token frequencies. Zero crossings change distinct count. Fixed multisets require matching multiplicities. For counting exactly k distinct subtract the two at-most totals.|n expected for constant-time updates per token per alignment|Minimum cover shrinks while valid. Longest bounded windows shrink on violation. Repeated required tokens need separate copies.
89|Digit divisibility|Extract each digit and test the original number modulo that digit. Equal digits occupy separate positions and can contribute twice.|d for d digits|Skip zero and keep the original dividend separate from the shrinking quotient.
120|Factorial recurrence|The product through n extends the product through n−1 by one factor. Starting at one preserves the empty product.|n multiplications with a rolling product|Zero factorial is one. Large products exceed exact JavaScript integer precision.
331|Emission order|Emit before descending for a countdown or after the child returns for ascending order. Each pending call remembers one number.|n outputs and n recursive frames|Stop before emitting the zero sentinel.
326 327 329|Integer reduction|Digit scans remove a decimal place by division. Powers halve the exponent because squaring absorbs pairs of factors. Factorials consume one factor at a time. Integer roots compare candidate squares.|n for sequential factors or output, log(n+1) for digit removal, halving or binary search|Use the correct identity at zero. Skip zero divisors and avoid overflowing square comparisons.
402|Square boundary|Search for the largest nonnegative integer whose square fits. For 15 the square of 3 fits and 4² exceeds the limit.|log(n+1) comparisons|Avoid overflow with a division comparison for positive candidates.
94 295 341 344 391|Lexicographic choice|Earlier positions dominate later ones. For constrained subsequences discard a worse suffix only while enough replacements remain. For next permutation increase the rightmost possible pivot and minimize its suffix.|n for one monotone pass or one permutation step, more for testing multiple splits|Equal leading digits in a merge require comparing remaining suffixes. Never discard the last required copy.
95 188 292 293 294 301 228|Monotone boundaries|Keep unresolved indices in order. A new extreme resolves a suffix of the stack. Histogram bars close at the first shorter height and use the remaining top as left boundary.|n amortized per row since each index enters and leaves once|Distinguish strictly greater from equal. Flush unfinished rectangles and limit circular searches to one wrap.
97 113 115 169 199 275 338 383|Prefix alignment|Index states by consumed lengths. A match can advance both prefixes. Skipping a symbol advances one. Count legal paths for subsequences or optimize length for edits. Decoding uses one prefix with one or two digit steps.|mn for two lengths or n for decoding|Initialize empty prefixes explicitly. Regex star may consume zero copies and a lone zero cannot decode.
98 99 107 152 162 164 378 347 348 342 343|List splicing|Find the predecessor and save the successor beyond the affected run. Connect those boundaries and repair reverse links for a doubly linked list. A fixed pointer gap locates offsets from the end.|n to locate, constant time per known splice|A sentinel handles head changes. Distinguish retaining one duplicate from removing the entire run.
100 101 163 354 362|Deferred pushes|Pop until the target depth, perform the edit and restore saved values in reverse removal order. Repeated bottom insertion reverses a stack.|n per deep edit, n² for repeated insertion|Fix the middle convention for even sizes. Recursive frames also occupy space.
103 104 156|Circular indexing|Map logical offset i to (head+i) modulo capacity. A separate size distinguishes full from empty.|1 per end operation on fixed storage|Normalize negative remainders before moving the head backward.
105 106 216 217 194|Key lookup and eviction|Hash keys to entries. For recency keep entries in a doubly linked order and move hits to the front. Frequency eviction uses separate recency lists per count.|1 expected per operation with hashing and linked buckets|A missing key differs from a stored zero. Update minimum frequency when its bucket empties.
108 227 265|Augmented stack|Store extrema alongside each prefix to restore them after pop. For bottom increments defer a delta at the last affected index and pass it down on pop.|1 per augmented push or pop, n for a simple interior maximum removal|Equal extrema must survive one pop. Clear stale deltas on slot reuse.
111 291 319 418|Priority relaxation|Extract the smallest unsettled label. With nonnegative costs no later detour can lower it. For bottleneck routes extend by maximum instead of addition.|(V+E) log V with indexed binary heap|Ignore stale entries. Discovery alone does not finalize a distance.
112 124 201|Directed cycles|Track active and finished vertices separately. An edge into the active path closes a cycle. In a successor graph subtract entry times for its length.|V+E with DFS|A previously finished vertex need not be on this path. A route into a cycle is unsafe.
116 193|Equivalence classes|A representative links related symbols. For ratios store each value relative to its parent and multiply along the chain. For letters maintain the smallest member.|α(n) amortized per ranked union or find with compression|Compression must update ratios too. Unknown variables lack a proven relationship.
119 352 306 307 373|String splits|Try a cut after each legal prefix. Palindrome partitioning permits only mirrored pieces. Scramble checks both aligned and exchanged children. Arithmetic search carries the last term to repair precedence.|n² with palindrome table for minimum cuts, n⁴ for cached scramble splits, exponential for unrestricted expression generation|Reject illegal leading zeros in numeric pieces. Cuts equal pieces minus one for nonempty text.
127 132 320 129 131 379|Local order|A rising adjacent pair points toward a peak on the right. In a rotated sorted range compare against the right endpoint to locate the minimum and identify sorted halves.|log n with decisive comparisons|A peak and a rotation break use different tests. Duplicate endpoints can force linear work.
128 254 255 390|Sorted frontiers|Expose one candidate per sorted stream in a min heap. Advance only the stream supplying the minimum. Pair sums form sorted rows and covering ranges also track the current maximum.|log k per advance across k streams|For range coverage stop once any stream runs out. A merge continues until all are empty.
130 153 154 155 182 183 177 424|Heap boundaries|The root exposes one extreme. A size-k min heap retains the k largest by evicting its smallest. For medians balance a lower max heap against an upper min heap.|log(h+1) per update with h heap entries|Heap storage is only partially ordered. Include tie rules when ranking equal frequencies.
133|Balance point|At position i the right sum equals total minus the left sum and the current value. Equal sides certify the pivot.|n for total and balance scans|Test before adding the pivot to the left sum.
333|Exclusive products|Store products strictly to the left and multiply by a running right product on the return scan. In [2,0,3] only the middle position avoids zero and receives 6.|n with constant extra storage beyond output|Write the result before including the current value. Division fails on zero.
229|Prefix spread|Every segment sum is a difference of prefixes. Absolute value removes the ordering constraint so the largest and smallest prefixes determine the optimum.|n with two extremes|Include the empty prefix zero or a winning segment starting at index zero can vanish.
238|Wrapped sums|A wrapped interval is the complement of a contiguous gap. Compare the ordinary best with total minus minimum subarray. In [5,−3,5] excluding −3 gives 10.|n with paired Kadane scans|If the minimum consumes everything, its complement is empty and cannot win.
239|Fixed width|Form the first k-term sum then add the entering value and subtract the leaving one. For [2,5,1] and width two, 7 becomes 6.|n with a rolling sum|Initialize from a real window so negative totals remain eligible.
408|XOR cancellation|Equal bits cancel under XOR. Combining prefixes at l and r+1 cancels every position before l and retains the inclusive query interval.|n+q for n values and q queries|Seed zero and shift the inclusive right endpoint by one.
222 369|Rectangle sums|Each cumulative corner combines the top and left strips minus their overlap. Four corners isolate a rectangle by inclusion and exclusion.|RC to build, constant per rectangle|Pad with a zero row and column and clip block bounds to the matrix.
136 174|Survivor coordinates|After removing player k restart at the next survivor. Undo that rotation by adding k modulo the restored size. For k=2 the zero-based survivors for sizes 1 through 5 are 0,0,2,0,2.|n with one rolling index|Convert to one-based numbering only after all rotations.
138 300 349 353 356 357 358 359 360 361 417 240|Chain reconstruction|Save the next link before redirecting a node. Reversing a segment turns its old head into its tail. Reconnect both ends or weave separated chains by alternating saved heads.|n for a constant number of list passes|Detach before weaving to prevent cycles. Verify group length before reversing a complete group.
139 178 298 302 416 332 384 385 392 446|Reachability states|Seed a queue with legal starts and expand unseen neighbors. Unit edges give shortest distances by layer. Reverse flow starts at oceans and border searches identify escaping regions.|V+E over the expanded state graph|Include the visited mask for all-node routes, potentially V·2^V states. Tree distance needs parent edges.
141 241|Marginal value|Take the greatest value per capacity unit first. Exchanging a lower yield unit for a higher one cannot decrease total value.|n log n to rank choices|Fractional exchange requires divisible goods or equal unit sizes for whole boxes.
146 266 280 441|Unmatched openings|Each closer consumes the latest compatible opening. A stack stores types or indices. For generation only extend prefixes with nonnegative balance.|n for validation or n per generated balanced string with pruning|A zero final balance cannot repair an earlier negative prefix. Reset the substring boundary after unmatched closers.
210|Valid suffix length|Keep unmatched opening indices above a base index. After a successful pop, subtract the new top from the current index to measure the valid suffix.|n with an index stack|An unmatched closer resets the base. Start with −1 so a valid prefix gets full length.
147 172 173 288 289 414 221 312|Constraint propagation|Assign one variable and rule out choices violating a neighbor, diagonal or capacity. Undo those exclusions on return. Two colors force each neighbor to the opposite color.|b^d assignments for d decisions with b choices, V+E for two-color BFS|Start every disconnected component. Symmetric empty buckets need only one trial.
148 438 345 394 395|Frequency structure|A histogram preserves multiplicity independent of order. Equal histograms identify anagrams. For separation tasks the most frequent symbol creates gaps other tokens must fill.|n to count plus u log u to rank u distinct symbols|Equal-frequency ties may change the required order. A cooling symbol cannot immediately reenter the eligible set.
350|Separated copies|Place a most frequent symbol in alternating slots first. Each pair of its copies needs a separator so more than half rounded up makes a solution impossible.|n+u log u for n characters and u sorted frequencies|Finish the even slots before wrapping to odd positions.
421 422|Cooldown frames|Arrange the most frequent tasks in rows. With maximum frequency f, cooldown c and t tied leaders, the span is at least (f−1)(c+1)+t. Other tasks fill gaps or extend the schedule.|n for a fixed alphabet|Take the larger of this bound and total tasks. Tied leaders all occupy the final row.
151 236 237 212 213 315 316|Tree summaries|Pass remaining path targets downward. Return subtree evidence upward. Two target branches meet at their ancestor. Robbery returns take and skip values while BST checks return extrema and sum.|n for constant summaries plus copied result paths|A root-to-leaf target must terminate at a leaf. Never combine invalid BST children.
157 158|Order conversion|Transferring a stack reverses arrival order. Keep a separate output stack until exhausted. A queue can expose the newest item by rotating older entries behind it.|1 amortized for a two-stack queue, n for a rotating push|Moving new arrivals onto pending output breaks FIFO order.
165 252|Interval closure|Process starts in order and extend the current end to the farthest overlapping endpoint. Character partitions use each symbol’s final occurrence as its endpoint.|n after ordering or n log n including sorting|Nested intervals must never shorten the active end.
310|Last occurrences|Record each letter’s last index. Extend the current end whenever a new letter reaches farther. At equality all letters seen in the part are exhausted.|n with a last-index map|Closing at the first repeated letter can split another letter across parts.
168|Product splits|Try each first positive part and compare leaving the remainder intact with splitting it optimally.|n² for all totals and first parts|The initial number must split even when keeping it whole would score higher.
170|Shared tail|Switch each pointer to the opposite head at the end. Both traverse the two private prefixes in opposite order and reach the shared suffix together.|n+m and constant space|For actual nodes compare identity. Equal values alone cannot prove shared storage.
195 196 260|Pointer alignment|Fast and slow pointers gain one position relative to each other per step. Inside a cycle that gap wraps. For intersection switch heads to equalize total distances.|n+m for two lists, constant auxiliary space|Compare node identity. Guard both fast links before advancing.
179|Knight geometry|A knight changes color on every move. Open tours on square boards exist for size one and sizes at least five. A 3 by 3 center has no legal edge.|1 to decide by size|An open tour need not return to its start. This criterion gives no route.
180 263 264 185 224|Threshold counting|Binary search the first feasible value. Greater speed reduces time, later days unlock flowers and larger candidate medians increase rank counts.|C log(D+1) for predicate cost C and integer span D|Round each required leg separately. Reset bouquet runs at unavailable flowers. Count duplicates in ranks.
181 261 268 282|Safe edges|The cheapest edge crossing a component cut can replace another crossing edge in a spanning tree without increasing cost.|E log E for Kruskal or V² for dense Prim|A disconnected graph yields a forest. Generating all point pairs already costs quadratic time.
187|Concatenation order|Order a before b when ab exceeds ba. Swapping an inverted adjacent pair increases the result without changing its surrounding digits. Thus 9 precedes 91 because 991 exceeds 919.|d n log n for n tokens of at most d digits|Collapse an all-zero result and compare as text to avoid precision loss.
197 198|Shared prefix|Compare each column with the corresponding character of the first word. A single mismatch excludes that column and all longer prefixes.|L for L total characters|Stop at the shortest word, including an empty one.
363 364 355|Token boundaries|Choose the unit before scanning. Prefixes compare aligned letters, reversal can move words or letters, Roman subtraction uses lookahead and numeric parsing stops at the first invalid digit.|L for a scan of L characters|For largest concatenation compare ab with ba instead of numeric order. Sorting n tokens adds O(n log n) comparisons.
365|Subtractive pairs|Compare a symbol with its successor. In IV the smaller I subtracts from V, whereas VI adds both values.|n adjacent comparisons|The last symbol has no larger successor and contributes positively.
403|Numeric prefix|After leading space and an optional sign, fold each digit into ten times the accumulator plus the digit. Stop at the first non-digit.|n for n characters|Only one leading sign is legal. Apply the specified range clamp before precision is lost.
189 234 235 346|Running extrema|A suffix maximum identifies surviving leaders. For sums ending here choose between extending and restarting. Products also need the minimum because a negative multiplier reverses order.|n with a rolling summary|Preserve the old minimum and maximum during an update. A nonempty maximum may be negative.
225|Run length|A one extends the active run by one and a zero resets it. Retain the maximum before the next reset.|n with two counters|The longest run may end before the input does.
233|Signed products|Track both extremes ending here. At −4 in [−2,3,−4] the previous minimum −6 becomes the winning product 24.|n with two rolling extremes|Compute both updates from the old pair. Include the new value alone to restart after zero.
191|Change inventory|A twenty needs fifteen back. Spending a ten and a five preserves two more fives than spending three fives and leaves more options for a later ten.|n with two bill counters|Serve in order. Future bills cannot repair a shortage.
423|Final round|If the target needs t purchases, customers up to that position receive at most t turns. Later customers receive at most t−1. Cap each contribution by actual demand.|n with a single sum|Stop at the target’s final purchase even if others still need tickets.
192 322 323|Choice trees|Choose one allowed symbol per position. Permutations remove the chosen occurrence until return while phone digits provide independent alphabets.|nP to write P length-n outputs with direct choices|Restore used positions. Equal symbols can duplicate entire sibling subtrees.
200|Run starts|Insert distinct values into a set. Expand only values lacking a predecessor so every consecutive run is traversed once.|n expected with hashing|Iterating duplicate starts from the original array can repeat long scans.
202|Minimal tails|Store the smallest ending for each increasing length. For [3,1,2], replacing 3 by 1 permits 2 to extend the length to two.|n log n with lower bound|Equal values cannot extend a strict sequence. Tails may mix different subsequences.
203 204 273 308|Palindrome intervals|Matching endpoints enclose a smaller palindrome. Subsequences can skip endpoints while substrings require the entire interior. Minimum insertions equal length minus longest palindromic subsequence length.|n² for interval DP or center expansion|Include even centers. Counting occurrences differs from counting distinct texts.
220 283 339 340|Cascading deletion|The reduced prefix is a stack. Only its final symbol or run can interact with the next character. A deletion exposes a fresh boundary.|n since each character enters and exits once|Retain run lengths for group deletion. Case cancellation requires opposite cases.
246 374 375|Sorted partitions|Global row order permits flattened binary search. With only column and row order use a corner to discard one line. Two sorted arrays admit complementary cuts with ordered cross-boundaries.|log(RC) for flattened search, R+C for staircase, log(min(m,n)+1) for two-array cuts|Use sentinel extremes for empty cut sides. Row order alone cannot justify flattening.
248 370 371 413 419 382|Tree structure|Compare corresponding roots and recurse on paired children. Reflection swaps pairings. Explicit null markers preserve missing branches during serialization.|n for aligned traversal, nm for naive subtree matching at every root|One missing child differs from two missing children. Values alone lose shape.
249 250 256 257 258 259 399|Ordered merge|The smaller remaining head is safe to emit because no later item in either run is smaller. Merge sort repeats this across balanced levels.|n+m per merge or n log n for merge sort|Choose left on ties for stability. Merge backward into spare array capacity to protect unread values.
281 404|Monotone windows|With positive inputs removing a prefix cannot increase the sum or product. Count valid product suffixes by window length or shrink a qualifying sum to minimize length.|n since each endpoint advances at most n times|Negative sums break monotonicity. Positive integer products never fall below one.
287 311 393 396 397 334|Partition boundaries|Maintain classified outer regions and an unknown middle. A swap from the right brings an unclassified item back. A stable partition instead appends to ordered buckets.|n per partition, expected n log n for randomized quicksort and n² worst case|Reinspect incoming values. Swapping can disturb required relative order.
314|Adjacent contributions|Each interior entry counts choices including or excluding the newest item, giving the sum of two parents.|n² for n rows|Both borders are one. Update right to left when reusing a row.
366 367|Cyclic offsets|Reduce shifts modulo length. A right rotation moves the final k items before the prefix while preserving order within each part.|n by reversal or list reconnection|Handle empty input before modulo and break any temporary cycle.
389|Dominated candidates|A later value at least as large expires later and dominates smaller tails. In [4,2,3] the 3 removes 2 but must wait behind 4.|n amortized with constant-time deque ends|Expire by index so duplicate maxima survive correctly.
400|Shrinking perimeter|Traverse the four exposed sides and contract each boundary after consuming it.|RC for R rows and C columns|Recheck boundaries before bottom and left passes to avoid repeating a single remaining line.
428 430|Complement lookup|For value x a prior target−x supplies the other endpoint. A BST can also expose sorted values by inorder traversal.|n expected with hashing|Look up before inserting so a value cannot pair with itself.
171|Reflection|Swap the two children at every node. Reflecting each resulting subtree completes the mirror by induction.|n with height-sized recursion stack|Traverse each original child exactly once. Two reflections should restore the input.
243 244 245|Bitwise trie|Choose an opposite bit at the highest available position because its weight exceeds all lower bits together. For bounded queries insert eligible values in threshold order.|w per trie operation for w bits after ordering|An empty eligible trie has no partner. Restore original query order.`
for (const row of bank.split('\n')) {
  const [indices, topic, theory, cost, warning] = row.split('|')
  assert(warning)
  for (const key of indices.split(' ')) {
    assert(!lessons.has(+key))
    lessons.set(+key, {topic, theory, cost, warning})
  }
}

function reasoning(walk, implementation) {
  const frames = walk.trace
  assert(frames[0].code === 'input' && frames.at(-1).code === 'return')
  const steps = frames.slice(1,-1).filter(s => s.code !== 'run(input)')
  const points = steps.filter(s => s.code.length <= 85)
  const chosen = points.length ? points : steps
  const explain = (expr,value) => {
    const match = expr.match(/^([\w.]+)\s*(===|!==|>=|<=|>|<)\s*([\w.]+)$/)
    if (match && /^(true|false)$/.test(value)) {
      const relation = {'===':'equals','!==':'differs from','>=':'is at least','<=':'is at most','>':'exceeds','<':'is below'}
      return 'The claim “'+match[1]+' '+relation[match[2]]+' '+match[3]+'” is '+value+'.'
    }
    if (/^Math\.max\(/.test(expr)) return 'Largest candidate  '+value
    if (/^Math\.min\(/.test(expr)) return 'Smallest candidate  '+value
    if (/^[\w.]+\s*=[^=>]/.test(expr)) return 'Store '+value+' in '+expr.split('=')[0].trim()
    if (/^\w+\.slice\(/.test(expr)) return 'Selected range  '+value
    if (/^\w+\.has\(/.test(expr)) return value==='true'?'Key already present':'Key absent'
  }
  const lines = ['Input  ' + frames[0].value]
  const picks = new Set([chosen[0],chosen[1], chosen.find(s => /^(true|false)$/.test(s.value)), chosen.at(-1)])
  for (const s of chosen.filter(s => picks.has(s))) {
    const earlier = steps.find(x => x !== s && x.code === s.code && steps.indexOf(x) < steps.indexOf(s))
    const expr = s.code.trim()
    const label = earlier && earlier.value !== s.value ? 'Previously ' + earlier.value + ', now '
      : /^(true|false)$/.test(s.value) ? 'Condition is '
      : /\.filter\(/.test(expr) && expr.endsWith(')') ? 'Expression yields '
      : implementation ? 'Computed value  ' : 'Evaluates to  '
    lines.push(expr + '  →  ' + (explain(expr,s.value) ?? label + s.value))
  }
  lines.push('Return  ' + frames.at(-1).value)
  return lines.join('\n')
}

const expected = new Map()
for (const row of courses) {
  const [name,,,,,,sequence] = row.split('|')
  const id = 'lab-' + name.toLowerCase().replace(/[^a-z0-9]+/g,'-')
  const keys = sequence.trim().split(/\s+/).map(Number)
  assert.equal(keys.length,25)
  assert(!expected.has(id))
  expected.set(id,{name,keys})
}

const client = new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:8000})
await client.connect()
try {
  await client.query(apply ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  await client.query("SET LOCAL lock_timeout = '5s'")
  const {rows} = await client.query(`
    SELECT c.id course, c.title course_title, m.id module, l.id, l.title, x.content_blocks blocks
    FROM courses c LEFT JOIN course_modules m ON m.course_id=c.id
    LEFT JOIN course_lessons l ON l.module_id=m.id AND l.course_id=c.id
    LEFT JOIN lesson_contents x ON x.lesson_id=l.id
    WHERE c.is_published AND c.id=ANY($1::text[])
    ORDER BY c.id,m.sort_order`, [[...expected.keys()]])
  assert.equal(rows.length,1000,'Expected 1000 published modules')
  const changes = []
  for (const [course,{name,keys}] of expected) {
    const group = rows.filter(r => r.course === course)
    assert.equal(group.length,50,course)
    const before = changes.length
    for (let i=0;i<50;i++) {
      const {id,module,blocks,title,course_title} = group[i]
      assert.equal(course_title,name)
      assert.equal(module,course+'-m'+(i+1))
      assert.equal(id,course+'-l'+(i+1))
      const key = keys[Math.floor(i/2)]
      const clean = titles[key].replace(/^\d+\. /,'').trim()
      const implementation = i%2 === 1
      assert.equal(title,(implementation?'Implement':'Trace')+' · '+clean)
      assert(Array.isArray(blocks) && blocks[0]?.title === 'Problem contract',id)
      const walk = blocks.find(b => b.type==='walkthrough')
      assert(walk?.title===clean && walk.example===1+i%2,id)
      const {topic,theory,cost,warning} = lessons.get(key)
      const prefix = id+'-study-v1-'
      const notes = [
        [topic,theory],
        [implementation?'Implementation checkpoints':'Worked example',reasoning(walk,implementation)],
        ['Time complexity · conceptual approach','Big-O growth · '+cost+'.'],
        ['Pitfall',warning]
      ].map(([title,content],j)=>({id:prefix+j,type:'rich_text',title,content}))
      const existing = blocks.filter(b => b.id?.startsWith(prefix))
      if (existing.length) {
        assert.deepEqual(existing,notes,'Existing enrichment differs for '+id)
      } else changes.push({id,notes})
    }
    console.log(name, changes.length-before, 'pending of 50')
  }
  // Splice in PostgreSQL so existing JSONB numbers never round-trip through JS.
  if (apply && changes.length) {
    const result = await client.query(`
      UPDATE lesson_contents x SET content_blocks =
        jsonb_build_array(x.content_blocks->0) || p.notes || (x.content_blocks - 0)
      FROM jsonb_to_recordset($1::jsonb) AS p(id text, notes jsonb)
      WHERE x.lesson_id=p.id`, [JSON.stringify(changes)])
    assert.equal(result.rowCount,changes.length)
  }
  await client.query(apply?'COMMIT':'ROLLBACK')
  console.log(apply?'Applied':'Read-only preview',changes.length,'changes,',1000-changes.length,'unchanged')
} catch (error) {
  await client.query('ROLLBACK').catch(()=>{})
  throw error
} finally {
  await client.end()
}
