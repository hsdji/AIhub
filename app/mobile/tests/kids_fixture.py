"""Kids-module demo fixture for iOS simulator walkthroughs.

Serves the same JSON shapes as /api/children* with made-up data.
Never reads real accounts and never talks to production.
Login: demo / fixture-password (the fixture iOS build also pre-seeds the cookie).
"""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
import json, math, re, struct, subprocess, time, uuid, zlib

CHILDREN = [
    {'id': 'c1', 'name': '小满', 'grade': '二年级', 'avatar': '🐰', 'color': '#FFC94A', 'sort': 0,
     'hasPin': False, 'materialCount': 6, 'readyCount': 5, 'subjectCount': 3,
     'unresolvedMistakes': 3, 'stars': 23, 'dictLists': 2, 'createdAt': '2026-11-20'},
    {'id': 'c2', 'name': '果果', 'grade': '一年级', 'avatar': '🦊', 'color': '#4FC3A1', 'sort': 1,
     'hasPin': True, 'materialCount': 2, 'readyCount': 2, 'subjectCount': 1,
     'unresolvedMistakes': 0, 'stars': 8, 'dictLists': 0, 'createdAt': '2026-11-22'},
]

def unit(uid, name, state, mastery=0, attempts=0, open_mistakes=0, done=False):
    return {'id': uid, 'name': name, 'orderIdx': 0, 'state': state, 'stateLabel': '',
            'mastery': mastery, 'source': 'textbook', 'sourceLabel': '教材目录',
            'confirmed': True, 'attempts': attempts, 'openMistakes': open_mistakes,
            'lastPracticeAt': '2026-11-29', 'done': done}

MATH_UNITS = [
    unit('u1', '表内乘法（一）', 'now', 62, 2, 2),
    unit('u2', '表内除法', 'weak', 35, 1, 1),
    unit('u3', '长度单位', 'ok', 88, 1, 0, done=True),
    unit('u4', '角的初步认识', 'doing', 52, 0, 0, done=True),
    unit('u5', '观察物体', 'todo'),
    unit('u6', '认识时间', 'todo'),
]
CN_UNITS = [unit('c-u1', '识字与写字', 'now', 58, 1, 1), unit('c-u2', '古诗诵读', 'todo'), unit('c-u3', '看图写话', 'doing', 44)]
EN_UNITS = [unit('e-u1', 'Unit 3 My friends', 'now', 66, 1, 0), unit('e-u2', 'Unit 4 My home', 'todo')]

def subject(name, kb, source, units, unresolved, practices):
    now = next((u for u in units if u['state'] == 'now'), None)
    weak = min(units, key=lambda u: u['mastery'] or 0) if units else None
    mastered = len([u for u in units if u['state'] == 'ok'])
    avg = round(sum(u['mastery'] for u in units) / len(units)) if units else 0
    done_count = len([u for u in units if u.get('done')])
    return {'name': name, 'kbId': kb, 'unitCount': len(units), 'source': 'textbook',
            'sourceLabel': source, 'confirmed': True, 'current': now, 'weakest': weak,
            'mastered': mastered, 'doneCount': done_count, 'avgMastery': avg, 'units': units,
            'unresolvedMistakes': unresolved, 'practiceCount': practices,
            'lastPracticeAt': '2026-11-29', 'recentPractices': []}

def center():
    return {
        'child': {'id': 'c1', 'name': '小满', 'grade': '二年级'},
        'capabilities': {'tutor': True, 'practice': True, 'practiceReady': True, 'askReady': True,
                         'missing': []},
        'subjects': [
            {**subject('数学', 'kb-math', '人教版二年级上册 · 已确认',
                       MATH_UNITS, 2, 4), 'recentPractices': DEMO_RECENT},
            subject('语文', 'kb-cn', '人教部编版二年级上册 · 已确认', CN_UNITS, 1, 2),
            subject('英语', 'kb-en', 'PEP 三年级上册 · 已确认', EN_UNITS, 0, 1),
        ],
        'options': {
            'scopes': [
                {'value': 'now', 'label': '跟着进度练'},
                {'value': 'weak', 'label': '补最弱的一课'},
                {'value': 'mix', 'label': '已学完 + 正在学'},
                {'value': 'mistake', 'label': '只订正错题'},
            ],
            'types': [
                {'value': 'choice', 'label': '单选题', 'default': True},
                {'value': 'fill', 'label': '填空题', 'default': True},
                {'value': 'judge', 'label': '判断题', 'default': True},
                {'value': 'multi', 'label': '多选题', 'default': True},
                {'value': 'match', 'label': '连线题', 'default': True},
                {'value': 'short', 'label': '简答题', 'default': False},
            ],
            'counts': [
                {'value': 5, 'minutes': '约 8 分钟'},
                {'value': 8, 'minutes': '约 13 分钟'},
                {'value': 12, 'minutes': '约 19 分钟'},
            ],
            'custom': {'min': 1, 'max': 60, 'default': 5},
            'difficulties': [
                {'value': 1, 'label': '基础', 'hint': '课本例题怎么考就怎么出，一步能做出来'},
                {'value': 2, 'label': '进阶', 'hint': '换个数字和说法出变式，要多想一步'},
                {'value': 3, 'label': '挑战', 'hint': '多步推理和易错点，有点绕但不超纲'},
            ],
            'difficultyDefault': 2,
        },
        'labels': {'scope': {'now': '跟着进度练'}, 'unitState': {'now': '现在在学'}},
    }

def q_choice(a, b, options, answer, explain, knowledge='表内乘法'):
    return {'q': f'{a} × {b} = ?', 'type': 'choice', 'options': options, 'answer': answer,
            'explain': explain, 'knowledge': knowledge, 'unitId': 'u1', 'unitName': '表内乘法（一）',
            'userAnswer': '', 'status': ''}

TEMPLATES = [
    {**q_choice(3, 4, ['7', '12', '9', '16'], '12', '三四十二：3 个 4 是 12。'), 'q': '3 × 4 = ?'},
    {'q': '15 里面有 __ 个十和 __ 个一。', 'type': 'fill', 'options': [],
     'answer': '1，5', 'explain': '15 = 1 个十 + 5 个一。', 'knowledge': '100 以内的数',
     'unitId': 'u1', 'unitName': '表内乘法（一）', 'blanks': [['1', '一'], ['5', '五']],
     'userAnswer': '', 'status': ''},
    {'q': '8 × 5 = 40。', 'type': 'judge', 'options': ['对', '错'], 'answer': '对',
     'explain': '五八四十，判断是对的。', 'knowledge': '表内乘法', 'unitId': 'u1',
     'unitName': '表内乘法（一）', 'userAnswer': '', 'status': ''},
    {'q': '下面哪些算式的结果是 24？（多选）', 'type': 'multi',
     'options': ['3 × 8', '4 × 6', '5 × 5', '6 × 4'], 'answer': '3 × 8｜4 × 6｜6 × 4',
     'explain': '3 × 8 = 24，4 × 6 = 24，6 × 4 = 24；5 × 5 = 25。', 'knowledge': '表内乘法',
     'unitId': 'u1', 'unitName': '表内乘法（一）', 'userAnswer': '', 'status': ''},
    {'q': '把算式和结果连起来。', 'type': 'match', 'options': [], 'answer': '3 × 6—18，4 × 5—20，7 × 2—14',
     'explain': '3 × 6 = 18，4 × 5 = 20，7 × 2 = 14。', 'knowledge': '表内乘法',
     'unitId': 'u1', 'unitName': '表内乘法（一）',
     'left': ['3 × 6', '4 × 5', '7 × 2'], 'right': ['20', '14', '18'],
     'userAnswer': '', 'status': ''},
    {**q_choice(6, 5, ['11', '30', '25', '35'], '30', '五六三十：6 盒，每盒 5 支，共 30 支。'),
     'q': '小明有 6 盒铅笔，每盒 5 支，一共有多少支？', 'unitId': 'u1', 'unitName': '表内乘法（一）'},
    {'q': '说说为什么 0 乘任何数都得 0？', 'type': 'short', 'options': [],
     'answer': '因为 0 乘一个数，就是 0 个这样的数相加，结果还是 0。',
     'explain': '说清楚「0 个几相加还是 0」就行。', 'knowledge': '乘法的意义',
     'unitId': 'u1', 'unitName': '表内乘法（一）', 'userAnswer': '', 'status': ''},
    {**q_choice(7, 8, ['54', '56', '48', '64'], '56', '七八五十六。'), 'q': '7 × 8 = ?'},
    {**q_choice(9, 3, ['27', '24', '21', '18'], '27', '三九二十七。'), 'q': '9 × 3 = ?'},
    {'q': '下面哪些算式的结果是 36？（多选）', 'type': 'multi',
     'options': ['4 × 9', '6 × 6', '5 × 7', '9 × 4'], 'answer': '4 × 9｜6 × 6｜9 × 4',
     'explain': '4 × 9 = 36，6 × 6 = 36，9 × 4 = 36；5 × 7 = 35。', 'knowledge': '表内乘法',
     'unitId': 'u1', 'unitName': '表内乘法（一）', 'userAnswer': '', 'status': ''},
]

PRACTICES = {}
ORDER = [0, 1, 2, 3, 4, 7, 8, 9, 5, 6]

# ---- 固定的演示练习：给截图直达页用，id 固定 ----
DEMO_ANSWER = {0: '12', 1: '1，5', 2: '对', 3: '3 × 8，4 × 6，6 × 4',
               4: '3 × 6—18，4 × 5—20，7 × 2—14'}

def demo_question(index, status='', response=''):
    item = json.loads(json.dumps(TEMPLATES[index]))
    item['status'] = status
    item['userAnswer'] = response
    return item

def seed_demo_practice(pid, indexes, settled=None, finished=False, difficulty=2):
    settled = settled or {}
    questions = [demo_question(i, *settled[i]) if i in settled else demo_question(i)
                 for i in indexes]
    PRACTICES[pid] = {
        'id': pid, 'subject': '数学', 'title': '数学 · 表内乘法（一） · 今日练习',
        'knowledge': '表内乘法', 'total': len(questions),
        'answered': 0, 'correct': 0, 'skipped': 0, 'pending': 0,
        'scope': 'now', 'scopeLabel': '跟着进度练', 'difficulty': difficulty,
        'unitId': 'u1', 'unitName': '表内乘法（一）',
        'units': [{'id': 'u1', 'name': '表内乘法（一）', 'state': 'now', 'mastery': 62}],
        'typeSummary': {}, 'finished': finished, 'createdAt': '2026-11-30',
        'finishedAt': '2026-11-30' if finished else '',
        'questions': questions,
    }

def seed_demo_practices():
    six = [0, 1, 2, 3, 4, 6]  # 单选、填空、判断、多选、连线、简答
    seed_demo_practice('pdemo-choice', six, {})
    seed_demo_practice('pdemo-fill', six, {0: ('right', DEMO_ANSWER[0])})
    seed_demo_practice('pdemo-judge', six,
                       {0: ('right', DEMO_ANSWER[0]), 1: ('right', DEMO_ANSWER[1])})
    seed_demo_practice('pdemo-multi', six,
                       {i: ('right', DEMO_ANSWER[i]) for i in (0, 1, 2)})
    seed_demo_practice('pdemo-match', six,
                       {i: ('right', DEMO_ANSWER[i]) for i in (0, 1, 2, 3)})
    seed_demo_practice('pdemo-short', six,
                       {i: ('right', DEMO_ANSWER[i]) for i in (0, 1, 2, 3, 4)})
    seed_demo_practice('pdemo-pending', six,
                       {i: ('right', DEMO_ANSWER[i]) for i in (0, 1, 2, 3, 4)})
    PRACTICES['pdemo-pending']['questions'][5]['userAnswer'] = (
        '因为 0 乘一个数，就是 0 个这样的数相加，结果还是 0。')
    # 全部答完但没交卷：落在最后一题，显示答错/答对的反馈卡
    seed_demo_practice('pdemo-wrongf', [0, 5, 7, 8],
                       {0: ('right', '12'), 5: ('right', '30'),
                        7: ('right', '56'), 8: ('wrong', '24')})
    seed_demo_practice('pdemo-rightf', [0, 5, 7, 8],
                       {0: ('right', '12'), 5: ('right', '30'),
                        7: ('wrong', '54'), 8: ('right', '27')})
    # 已交卷：结算页
    seed_demo_practice('pdemo-summary', six,
                       {0: ('right', '12'), 1: ('right', '1，5'), 2: ('wrong', '错'),
                        3: ('skipped', ''), 4: ('right', DEMO_ANSWER[4]),
                        6: ('right', '因为 0 乘任何数，就是 0 个这样的数相加，结果还是 0。')},
                       finished=True, difficulty=3)

seed_demo_practices()

DEMO_RECENT = []  # 在 practice_view 定义之后填充（练习中心「最近练的」）

def norm(value):
    text = (value or '').strip().lower()
    return re.sub(r'[\s　,，、;；。\.！!？?：:\'"“”‘’（）()\[\]【】—\-]', '', text)

def split_list(value):
    return [x for x in re.split(r'[，,、;；]', value or '') if x.strip()]

def grade(question, response):
    kind = question['type']
    if kind == 'choice' or kind == 'judge':
        return norm(response) == norm(question['answer'])
    if kind == 'multi':
        mine = sorted(norm(x) for x in split_list(response))
        truth = sorted(norm(x) for x in re.split(r'[｜|，,、;；]', question['answer']))
        return mine == truth
    if kind == 'fill':
        mine = split_list(response)
        truth = split_list(question['answer'])
        if len(mine) != len(truth):
            return False
        for order, expected in enumerate(truth):
            alts = question.get('blanks', [])
            allowed = alts[order] if order < len(alts) else [expected]
            if norm(mine[order]) not in [norm(x) for x in allowed]:
                return False
        return True
    if kind == 'match':
        def pairs(text):
            out = {}
            for piece in split_list(text):
                if '—' in piece:
                    left, right = piece.split('—', 1)
                    out[norm(left)] = norm(right)
            return out
        return pairs(response) == pairs(question['answer']) and bool(pairs(response))
    return False

def progress(practice):
    qs = practice['questions']
    answered = len([q for q in qs if q['status'] in ('right', 'wrong')])
    correct = len([q for q in qs if q['status'] == 'right'])
    skipped = len([q for q in qs if q['status'] == 'skipped'])
    pending = len([q for q in qs if q['type'] == 'short' and q.get('userAnswer') and not q['status']])
    return {'answered': answered, 'total': practice['total'], 'correct': correct,
            'skipped': skipped, 'finished': practice['finished']}

def practice_view(practice):
    view = dict(practice)
    view.update(progress(practice))
    level = int(practice.get('difficulty') or 2)
    view['difficulty'] = level
    view['difficultyLabel'] = {1: '基础', 2: '进阶', 3: '挑战'}.get(level, '进阶')
    view['pending'] = len([q for q in practice['questions']
                           if q['type'] == 'short' and q.get('userAnswer') and not q['status']])
    return view

def make_practice(body):
    types = body.get('types') or ['choice', 'fill', 'judge', 'multi', 'match']
    count = int(body.get('count') or 5)
    count = max(1, min(60, count))
    pool = [TEMPLATES[i] for i in ORDER if TEMPLATES[i]['type'] in types]
    if not pool:
        pool = [TEMPLATES[0]]
    questions = []
    for n in range(count):
        template = json.loads(json.dumps(pool[n % len(pool)]))
        questions.append(template)
    subject_name = body.get('subject') or '数学'
    practice = {
        'id': 'p-' + uuid.uuid4().hex[:8],
        'subject': subject_name,
        'title': f'{subject_name} · 表内乘法（一） · 今日练习',
        'knowledge': '表内乘法',
        'total': len(questions),
        'answered': 0, 'correct': 0, 'skipped': 0, 'pending': 0,
        'scope': body.get('scope') or 'now',
        'scopeLabel': {'now': '跟着进度练', 'weak': '补最弱的一课', 'mix': '已学完 + 正在学',
                       'mistake': '只订正错题'}.get(body.get('scope') or 'now', '跟着进度练'),
        'difficulty': int(body.get('difficulty') or 2),
        'unitId': 'u1', 'unitName': '表内乘法（一）',
        'units': [{'id': 'u1', 'name': '表内乘法（一）', 'state': 'now', 'mastery': 62}],
        'typeSummary': {},
        'finished': False, 'createdAt': '2026-11-30', 'finishedAt': '',
        'questions': questions,
    }
    PRACTICES[practice['id']] = practice
    return practice

MISTAKES = [
    {'id': 'm1', 'subject': '数学', 'knowledge': '表内除法', 'question': '18 ÷ 3 = ?',
     'reason': '写的是「5」', 'source': 'practice', 'unitId': 'u2', 'unitName': '表内除法',
     'wrongCount': 2, 'resolved': False, 'createdAt': '2026-11-28', 'updatedAt': '2026-11-29'},
    {'id': 'm2', 'subject': '数学', 'knowledge': '表内乘法', 'question': '6 × 7 = ?',
     'reason': '选了「48」', 'source': 'practice', 'unitId': 'u1', 'unitName': '表内乘法（一）',
     'wrongCount': 1, 'resolved': False, 'createdAt': '2026-11-27', 'updatedAt': '2026-11-27'},
    {'id': 'm3', 'subject': '语文', 'knowledge': '识字与写字', 'question': '「碧」的部首是什么？',
     'reason': '写的是「王」', 'source': 'manual', 'unitId': 'c-u1', 'unitName': '识字与写字',
     'wrongCount': 1, 'resolved': True, 'createdAt': '2026-11-25', 'updatedAt': '2026-11-26'},
]

def mistake_book():
    groups = {}
    for item in MISTAKES:
        groups.setdefault(item['knowledge'], []).append(item)
    return {
        'items': MISTAKES,
        'groups': [{'knowledge': key, 'count': len(items),
                    'unresolved': len([x for x in items if not x['resolved']]),
                    'weak': any(not x['resolved'] for x in items), 'items': items}
                   for key, items in groups.items()],
        'units': [],
        'stats': {'total': len(MISTAKES),
                  'unresolved': len([x for x in MISTAKES if not x['resolved']]),
                  'mastered': len([x for x in MISTAKES if x['resolved']])},
    }

STAR_DATA = {
    'total': 23, 'week': 9, 'resolvedMistakes': 5,
    'activities': [
        {'type': 'practice', 'title': '数学 · 表内乘法练了一组', 'count': 3, 'at': '2026-11-29'},
        {'type': 'mistake', 'title': '订正对 2 道错题', 'count': 2, 'at': '2026-11-28'},
        {'type': 'dictation', 'title': '英语单词听写 8 个', 'count': 2, 'at': '2026-11-27'},
    ],
}

# ---- 手机「知识库」：孩子的资料库（与 Web 家长端同一份数据形状） ----

GENERAL_KBS = [
    {'id': 'kb-g1', 'name': '班主任工作手册', 'doc_count': 12},
    {'id': 'kb-g2', 'name': '小学语文教研', 'doc_count': 8},
]

def lib_embed(total, done):
    return {'canEmbed': True, 'signature': 'fixture-sig',
            'totalChunks': total, 'embeddedChunks': done, 'staleDocs': 0}

def lib_subject(name, kb, count, ready, citable, units, done_units, current,
                mistakes, practices, embed):
    return {'subject': name, 'kbId': kb, 'sort': 0, 'count': count, 'readyCount': ready,
            'citableCount': citable, 'unitCount': units, 'unitsDone': done_units,
            'currentUnit': current, 'unresolvedMistakes': mistakes,
            'practiceCount': practices, 'embed': embed}

def lib_material(mid, kb, subject, title, source_type, source_name, chars, chunks, status,
                 material_type, allow, media='', unit='', unit_name='', note='', error=''):
    return {'id': mid, 'kbId': kb, 'subject': subject, 'title': title,
            'sourceType': source_type, 'sourceName': source_name,
            'charCount': chars, 'chunkCount': chunks, 'status': status, 'error': error,
            'materialType': material_type, 'allowCitation': allow, 'mediaKind': media,
            'note': note, 'unitId': unit, 'unitName': unit_name, 'createdAt': '2026-11-29'}

LIBRARIES = {
    'c1': {
        'child': {'id': 'c1', 'name': '小满', 'grade': '二年级', 'avatar': '🐰',
                  'color': '#FFC94A', 'hasPin': False},
        'subjects': [
            lib_subject('数学', 'kb-math', 3, 3, 2, 6, 2, '表内乘法（一）', 2, 4, lib_embed(46, 46)),
            lib_subject('语文', 'kb-cn', 3, 2, 2, 3, 0, '识字与写字', 1, 2, lib_embed(24, 18)),
            lib_subject('英语', 'kb-en', 1, 0, 1, 2, 0, 'Unit 3 My friends', 0, 1, lib_embed(0, 0)),
        ],
        'embed': lib_embed(70, 64),
        'materials': [
            lib_material('m1', 'kb-math', '数学', '口算天天练.pdf', 'pdf', '口算天天练.pdf',
                         1820, 6, 'ready', '教辅', True, '', 'u1', '表内乘法（一）',
                         note='每天一页，做完对答案'),
            lib_material('m2', 'kb-math', '数学', '第二单元答案.pdf', 'pdf', '第二单元答案.pdf',
                         940, 3, 'ready', '答案', False),
            lib_material('m3', 'kb-math', '数学', '课文朗读·乘法口诀.mp3', 'media',
                         '课文朗读·乘法口诀.mp3', 0, 0, 'ready', '音频', False, media='audio'),
            lib_material('m4', 'kb-cn', '语文', '第一单元复习提纲.pdf', 'pdf',
                         '第一单元复习提纲.pdf', 1842, 6, 'ready', '教辅', True,
                         '', 'c-u1', '识字与写字'),
            lib_material('m5', 'kb-cn', '语文', '生字书写示范.mp4', 'media', '生字书写示范.mp4',
                         0, 0, 'ready', '视频', False, media='video'),
            lib_material('m6', 'kb-cn', '语文', '看图写话练习.png', 'image',
                         '看图写话练习.png', 0, 0, 'indexing', '练习', True, '', 'c-u3', '看图写话'),
            lib_material('m7', 'kb-en', '英语', 'Unit 3 单词表.pdf', 'image', 'Unit 3 单词表.pdf',
                         0, 0, 'failed', '教辅', True, '', 'e-u1', 'Unit 3 My friends',
                         error='图片模糊，识别不出文字，请到 Web 家长端重传清晰照片'),
        ],
    },
    'c2': {
        'child': {'id': 'c2', 'name': '果果', 'grade': '一年级', 'avatar': '🦊',
                  'color': '#4FC3A1', 'hasPin': True},
        'subjects': [
            lib_subject('数学', 'kb-math-2', 1, 1, 1, 2, 0, '10 以内的加减法', 0, 1,
                        lib_embed(9, 9)),
        ],
        'embed': lib_embed(9, 9),
        'materials': [
            lib_material('m8', 'kb-math-2', '数学', '数一数.pdf', 'pdf', '数一数.pdf',
                         620, 2, 'ready', '绘本', True, '', 'g-u1', '10 以内的加减法'),
        ],
    },
}

# 演示「解析中自动就绪」：第一次被问到 6 秒后，《看图写话练习.png》变成 ready
BUSY_SINCE = {}

def library_payload(child_id):
    base = LIBRARIES[child_id]
    now = time.time()
    for item in base['materials']:
        if item['id'] == 'm6' and item['status'] != 'ready':
            since = BUSY_SINCE.setdefault('m6', now)
            if now - since >= 6:
                item['status'] = 'ready'
                item['charCount'] = 860
                item['chunkCount'] = 5
                item['error'] = ''
    return {'child': base['child'], 'subjects': base['subjects'], 'embed': base['embed'],
            'capabilities': {'tutor': True, 'practice': True},
            'materials': base['materials']}

DOC_CONTENTS = {
    'm1': '\n'.join([
        '## 一、表内乘法（一）',
        '1. 2～6 的乘法口诀要能顺着背、倒着背、挑着背。',
        '2. 每句口诀都能说出「几个几」的意思，例如三四十二表示 3 个 4 是 12。',
        '## 二、常见易错',
        '5 × 5 = 25，不要写成 5 + 5 = 10。',
        '口诀「二六十二」对应 2 × 6 = 12 和 6 × 2 = 12 两个算式。',
        '## 三、口算要求',
        '每天一页，限时 5 分钟；错题当天订正，并在错题本里写清错因。',
    ]),
    'm2': '\n'.join([
        '## 第二单元答案',
        '一、口算：12，18，24，30，36',
        '二、填空：3，6，四六二十四',
        '三、解决问题：6 × 4 = 24（个）',
    ]),
    'm4': '\n'.join([
        '## 一、会认的字（共 24 个）',
        '秋 气 了 树 叶 片 大 飞 会 个 的 船 两 头 在 里 看 见 闪 星 江 南 可 采 莲',
        '## 二、会写的字（共 8 个）',
        '了 子 人 大 月 儿 头 里',
        '## 三、词语积累',
        '秋天 树叶 小船 星星 江南 采莲',
        '## 四、课文回顾',
        '《秋天》：天气凉了，树叶黄了，一片片叶子从树上落下来……',
        '《小小的船》：弯弯的月儿小小的船，小小的船儿两头尖……',
        '《江南》：江南可采莲，莲叶何田田……',
        '## 五、背诵要求',
        '《小小的船》《江南》要求全文背诵，注意「莲」「尖」的读音。',
    ]),
    'm6': '\n'.join([
        '## 看图写话：帮妈妈做家务',
        '图上画的是什么时候？谁在什么地方做什么？先说一说，再写下来。',
        '提示：用上「先……然后……最后……」的顺序词。',
        '例：星期天早上，我在家里帮妈妈擦桌子，妈妈夸我长大了。',
    ]),
    'm8': '\n'.join([
        '## 数一数',
        '1 个苹果、2 只小鸟、3 朵花……数的时候手指点一个数一个，不要跳。',
        '最后一共数到几，就用数字几记下来。',
    ]),
}

MEDIA_DIR = Path('/tmp/kids_fixture_media')

def media_file(name, kind):
    """按需生成演示音视频；没有 ffmpeg 就退回内置 WAV，保证播放器能用。"""
    target = MEDIA_DIR / name
    if target.exists():
        return target
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    try:
        if kind == 'audio':
            subprocess.run(
                ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi',
                 '-i', 'sine=frequency=440:duration=6', '-b:a', '48k', str(target)],
                check=True, timeout=30)
        else:
            subprocess.run(
                ['ffmpeg', '-y', '-loglevel', 'error',
                 '-f', 'lavfi', '-i', 'testsrc=duration=6:size=640x360:rate=24',
                 '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
                 '-shortest', '-pix_fmt', 'yuv420p', str(target)],
                check=True, timeout=60)
    except Exception:
        return None
    return target

_FALLBACK_WAV = None

def fallback_wav():
    global _FALLBACK_WAV
    if _FALLBACK_WAV is None:
        rate = 8000
        frames = bytearray()
        for i in range(rate * 4):
            frames += struct.pack('<h', int(3000 * math.sin(2 * math.pi * 440 * i / rate)))
        _FALLBACK_WAV = (
            b'RIFF' + struct.pack('<I', 36 + len(frames)) + b'WAVEfmt '
            + struct.pack('<IHHIIHH', 16, 1, 1, rate, rate * 2, 2, 16)
            + b'data' + struct.pack('<I', len(frames)) + bytes(frames))
    return _FALLBACK_WAV

def media_payload(doc_id):
    if doc_id == 'm5':
        clip = media_file('clip.mp4', 'video')
        if clip:
            return clip.read_bytes(), 'video/mp4'
        return fallback_wav(), 'audio/wav'
    tone = media_file('tone.mp3', 'audio')
    if tone:
        return tone.read_bytes(), 'audio/mpeg'
    return fallback_wav(), 'audio/wav'


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        print(self.command, self.path, flush=True)

    def reply(self, status, obj, cookie=None):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        if cookie:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()
        self.wfile.write(data)

    def authed(self):
        return self.headers.get('Cookie', '').find('aihub_session=fixture') >= 0

    def body(self):
        raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        try:
            return json.loads(raw or b'{}')
        except Exception:
            return {}

    def send_media(self, payload, ctype, head=False):
        """流式播放需要 Range；AVPlayer 探测会先发 HEAD / Range 请求。"""
        data, start, end = payload, 0, len(payload) - 1
        match = re.match(r'bytes=(\d*)-(\d*)', self.headers.get('Range') or '')
        if match and data:
            if match.group(1):
                start = int(match.group(1))
            if match.group(2):
                end = min(int(match.group(2)), len(data) - 1)
            chunk = data[start:end + 1]
            self.send_response(206)
            self.send_header('Content-Range', f'bytes {start}-{end}/{len(data)}')
        else:
            chunk = data
            self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Length', str(len(chunk)))
        self.end_headers()
        if not head:
            self.wfile.write(chunk)

    def do_HEAD(self):
        path = self.path.split('?')[0]
        match = re.match(r'^/api/documents/([\w-]+)/file$', path)
        if match and 't=' in self.path:
            payload, ctype = media_payload(match.group(1))
            return self.send_media(payload, ctype, head=True)
        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/api/auth/status':
            return self.reply(200, {'needsSetup': False, 'registrationEnabled': False})
        # 播放器带不了 Cookie，只带 ?t= 只读令牌（与线上白名单一致）
        match = re.match(r'^/api/documents/([\w-]+)/file$', path)
        if match and 't=' in self.path:
            payload, ctype = media_payload(match.group(1))
            return self.send_media(payload, ctype)
        if not self.authed():
            return self.reply(401, {'error': '登录已过期'})
        if path == '/api/auth/me':
            return self.reply(200, {'user': {'username': 'demo', 'isAdmin': False}})
        if path == '/api/children':
            return self.reply(200, {'items': CHILDREN})
        if path == '/api/knowledge-bases':
            return self.reply(200, {'items': GENERAL_KBS})
        match = re.match(r'^/api/children/([\w-]+)/library$', path)
        if match and match.group(1) in LIBRARIES:
            return self.reply(200, library_payload(match.group(1)))
        match = re.match(r'^/api/documents/([\w-]+)/content$', path)
        if match:
            doc_id = match.group(1)
            return self.reply(200, {'content': DOC_CONTENTS.get(doc_id, ''),
                                    'document': {'id': doc_id, 'title': '', 'status': 'ready'}})
        if path == '/api/children/c1/report':
            from urllib.parse import parse_qs, urlsplit
            subject = parse_qs(urlsplit(self.path).query).get('subject', [''])[0]
            if subject == '科学':
                return self.reply(503, {'error': '学习报告暂时无法读取'})
            active = subject != '英语'
            units = [{'subject': name, 'mastered': 1, 'total': 4, 'avgMastery': 50}
                     for name in ([subject] if subject else ['数学', '语文'])] if active else []
            return self.reply(200, {
                'availableSubjects': ['数学', '语文', '英语', '科学'],
                'hasData': active, 'units': units,
                'kpis': {'practices': (3 if subject else 7) if active else 0},
                'advice': ['坚持每天练习'] if active else [],
            })
        if path == '/api/children/c1/sessions':
            return self.reply(200, {'items': [{'id': 'fixture-photo-session', 'subject': '数学',
                'title': '两步加法', 'updatedAt': '2026-12-08 12:00:00'}]})
        if path == '/api/children/c1/sessions/fixture-photo-session':
            return self.reply(200, {'session': {'photoClassification': {
                'detectedSubject': '', 'bankSubject': '', 'hasTranscript': True}}, 'messages': [
                {'id': 'question', 'role': 'user', 'content': '怎么计算？',
                 'ocrText': '13 + 2 + 3 = ?', 'imageId': 'fixture-photo'},
                {'id': 'answer', 'role': 'assistant', 'content': '先算 13 加 2，再加 3。'},
            ]})
        if path == '/api/chat/images/fixture-photo':
            def chunk(name, content):
                return struct.pack('>I', len(content)) + name + content + struct.pack('>I', zlib.crc32(name + content))
            header = struct.pack('>IIBBBBB', 320, 200, 8, 2, 0, 0, 0)
            pixels = (b'\0' + b'\xff\xd0\x66' * 320) * 200
            raw = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b'')
            return self.send_media(raw, 'image/png')
        if path.startswith('/api/children/c1/question-bank/') and path.endswith('/questions'):
            from urllib.parse import unquote
            subject = unquote(path.split('/')[-2])
            items = [{'id': 'bank-math-example', 'q': '13 + 2 = ？', 'knowledge': '20 以内加法',
                      'unitName': '20 以内加法', 'options': ['14', '15', '16']}]
            if subject == '英语':
                items = [{'id': 'bank-en-example', 'q': 'Choose the word for 苹果', 'knowledge': '水果词汇',
                          'unitName': '水果', 'options': ['apple', 'pear', 'peach']}]
            return self.reply(200, {'items': items, 'nextBefore': None})
        if path.startswith('/api/children/c1/question-bank/'):
            from urllib.parse import unquote
            subject = unquote(path.rsplit('/', 1)[-1])
            return self.reply(200, {
                'subject': subject, 'unitCount': 3, 'active': 80 if subject == '数学' else 36, 'due': 2,
                'updatedUnits': 3, 'failedUnits': 0, 'updating': False, 'review': [], 'topics': [], 'papers': [],
                'canExpand': True, 'expansionSize': 20,
            })
        if path == '/api/children/c1/practice-center':
            return self.reply(200, center())
        if path == '/api/children/c1/stars':
            return self.reply(200, STAR_DATA)
        if path == '/api/children/c1/mistakes':
            return self.reply(200, mistake_book())
        match = re.match(r'^/api/children/c1/practices/([\w-]+)$', path)
        if match:
            practice = PRACTICES.get(match.group(1))
            if not practice:
                return self.reply(404, {'error': '这份练习不存在'})
            return self.reply(200, practice_view(practice))
        return self.reply(200, {'items': []})

    def do_POST(self):
        path = self.path.split('?')[0]
        body = self.body()
        if path == '/api/auth/login':
            if body.get('password') != 'fixture-password':
                return self.reply(401, {'error': '账号或密码错误'})
            return self.reply(200, {'user': {'username': 'demo', 'isAdmin': False}},
                              'aihub_session=fixture; HttpOnly; Path=/')
        if not self.authed():
            return self.reply(401, {'error': '登录已过期'})
        if path == '/api/children/c1/photo-ocr':
            return self.reply(201, {'image': {'id': 'fixture-photo'}, 'text': '', 'warning': ''})
        if path == '/api/children/c1/ask':
            time.sleep(4)
            events = [{'type': 'meta', 'sessionId': 'fixture-photo-session'}]
            if body.get('question') == '失败':
                events.append({'type': 'error', 'message': 'AI 老师暂时不可用'})
            else:
                answer = '最终答案：15'
                if body.get('question') == '长讲解':
                    answer = ('先把 8 + 7 拆成 8 + 2 + 5。\n括号（ ）中填 15，5 × 3 = 15。\n' * 30) + answer
                events += [
                    {'type': 'delta', 'content': answer},
                    {'type': 'done', 'sessionId': 'fixture-photo-session', 'aborted': False},
                ]
            data = ''.join(f'data: {json.dumps(event, ensure_ascii=False)}\n\n' for event in events).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == '/api/children':
            child = {'id': 'c' + uuid.uuid4().hex[:6], 'name': body.get('name', '新孩子'),
                     'grade': body.get('grade', ''), 'avatar': body.get('avatar', '🐰'),
                     'color': body.get('color', '#FFC94A'), 'sort': len(CHILDREN),
                     'hasPin': False, 'materialCount': 0, 'readyCount': 0, 'subjectCount': 0,
                     'unresolvedMistakes': 0, 'stars': 0, 'dictLists': 0,
                     'createdAt': '2026-11-30'}
            CHILDREN.append(child)
            return self.reply(201, {'id': child['id']})
        if path == '/api/children/c1/verify-pin':
            return self.reply(200, {'ok': body.get('pin') == '1234', 'required': True})
        if path == '/api/children/c2/verify-pin':
            return self.reply(200, {'ok': body.get('pin') == '1234', 'required': True})
        if path == '/api/children/c1/practices/generate':
            return self.reply(200, make_practice(body))
        match = re.match(r'^/api/children/c1/practices/([\w-]+)/(answer|skip|grade|finish)$', path)
        if match:
            practice = PRACTICES.get(match.group(1))
            if not practice:
                return self.reply(404, {'error': '这份练习不存在'})
            questions = practice['questions']
            index = int(body.get('index') or 0)
            if match.group(2) == 'finish':
                for order, item in enumerate(questions):
                    if item['status'] in ('right', 'wrong'):
                        continue
                    if item['type'] == 'short' and item.get('userAnswer'):
                        continue
                    item['status'] = 'skipped'
                practice['finished'] = True
                practice['finishedAt'] = '2026-11-30'
                return self.reply(200, practice_view(practice))
            if not (0 <= index < len(questions)):
                return self.reply(400, {'error': '没有这道题'})
            item = questions[index]
            if match.group(2) == 'skip':
                if not item['status']:
                    item['status'] = 'skipped'
                    if progress(practice)['answered'] + progress(practice)['skipped'] >= practice['total']:
                        practice['finished'] = True
                return self.reply(200, {'correct': False, 'answer': item['answer'],
                                        'explain': item['explain'], 'pending': False,
                                        'type': item['type'], 'progress': progress(practice)})
            if match.group(2) == 'grade':
                item['status'] = 'right' if body.get('correct') else 'wrong'
                practice['finished'] = True
                return self.reply(200, {'correct': bool(body.get('correct')),
                                        'answer': item['answer'], 'explain': item['explain'],
                                        'pending': False, 'type': 'short',
                                        'progress': progress(practice)})
            # answer
            value = (body.get('answer') or '').strip()
            if item['status']:
                return self.reply(200, {'correct': item['status'] == 'right',
                                        'answer': item['answer'], 'explain': item['explain'],
                                        'pending': False, 'type': item['type'],
                                        'progress': progress(practice)})
            if item['type'] == 'short':
                item['userAnswer'] = value[:500]
                return self.reply(200, {'correct': False, 'answer': item['answer'],
                                        'explain': item['explain'], 'pending': True,
                                        'type': 'short', 'progress': progress(practice)})
            right = grade(item, value)
            item['userAnswer'] = value[:300]
            item['status'] = 'right' if right else 'wrong'
            done = progress(practice)
            if done['answered'] + done['skipped'] >= practice['total']:
                practice['finished'] = True
            return self.reply(200, {'correct': right, 'answer': item['answer'],
                                    'explain': item['explain'], 'pending': False,
                                    'type': item['type'], 'progress': progress(practice)})
        return self.reply(200, {'ok': True})

    def do_PATCH(self):
        path = self.path.split('?')[0]
        body = self.body()
        if not self.authed():
            return self.reply(401, {'error': '登录已过期'})
        match = re.match(r'^/api/children/c1/mistakes/([\w-]+)$', path)
        if match:
            for item in MISTAKES:
                if item['id'] == match.group(1):
                    item['resolved'] = bool(body.get('resolved'))
                    return self.reply(200, {'id': item['id'], 'resolved': item['resolved']})
        return self.reply(200, {'ok': True})

    def do_DELETE(self):
        if not self.authed():
            return self.reply(401, {'error': '登录已过期'})
        match = re.match(r'^/api/children/([\w-]+)$', self.path.split('?')[0])
        if match:
            global CHILDREN
            CHILDREN = [c for c in CHILDREN if c['id'] != match.group(1)]
        return self.reply(200, {'ok': True})

DEMO_RECENT.extend([practice_view(PRACTICES['pdemo-summary']),
                    practice_view(PRACTICES['pdemo-multi'])])

if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0', 3197), Handler).serve_forever()
