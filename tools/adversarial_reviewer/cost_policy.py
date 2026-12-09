"""Repository review limits; neither a revision nor a comment creates dollars."""
from datetime import date, datetime, timezone
import json
import os
import re

PR_LIMIT = 2_000_000_000  # nanodollars: $2 for the lifetime of a PR
DAILY_LIMIT = 5_000_000_000  # nanodollars: $5 per repository per UTC day


def utc_day():
    return datetime.now(timezone.utc).date().isoformat()


def context():
    from budget import BudgetError
    repository = os.environ.get('GITHUB_REPOSITORY', '')
    number = os.environ.get('PR_NUMBER', '')
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository) or not re.fullmatch(r'[1-9][0-9]*', number):
        raise BudgetError('repository and PR identity required')
    return repository.lower(), int(number)


def validate_attribution(repository, pr, started, settled):
    from budget import BudgetError
    try:
        if (not isinstance(repository, str) or not re.fullmatch(r'[a-z0-9_.-]+/[a-z0-9_.-]+', repository)
                or type(pr) is not int or pr < 0 or date.fromisoformat(started).isoformat() != started
                or started > utc_day() or (settled is not None and (
                    date.fromisoformat(settled).isoformat() != settled or not started <= settled <= utc_day()))):
            raise ValueError()
    except (ValueError, TypeError):
        raise BudgetError('invalid call attribution') from None


def remaining(db, repository, pr):
    from budget import BudgetError, LIMIT
    cap = PR_LIMIT
    approval = None
    if os.environ.get('SAVIOR_PR_ALLOWANCE'):
        approval = json.loads(os.environ['SAVIOR_PR_ALLOWANCE'])
        binding = dict(repository=repository, pr=pr, head=os.environ['HEAD_SHA'], base=os.environ['BASE_SHA'],
                       run=os.environ['GITHUB_RUN_ID'], attempt=os.environ['GITHUB_RUN_ATTEMPT'])
        cap = approval.get('cap_nanodollars')
        if (any(approval.get(k) != v for k, v in binding.items()) or binding['attempt'] != '1'
                or type(cap) is not int or not PR_LIMIT < cap <= LIMIT or cap % 10_000_000
                or not approval.get('actor') or type(approval.get('actor_id')) is not int or approval['actor_id'] <= 0):
            raise BudgetError('invalid scoped PR spending approval')
    day = utc_day()
    rows = db.execute('SELECT c.reserved,c.charged,a.repository,a.pr,a.started,a.settled,f.call_id '
                      'FROM calls c LEFT JOIN attribution a ON a.call_id=c.id '
                      'LEFT JOIN funding f ON f.call_id=c.id').fetchall()
    pr_spent, daily_spent, pilot_spent = 0, 0, 0
    for reserved, charged, repo, number, started, settled, funded in rows:
        if type(reserved) is not int or reserved < 0 or (charged is not None and (type(charged) is not int or charged < 0)):
            raise BudgetError('invalid historical charge')
        if repo is None:
            raise BudgetError('historical spending lacks PR or UTC attribution; reconciliation required')
        validate_attribution(repo, number, started, settled)
        if (charged is None) != (settled is None) or (charged is not None and charged > reserved):
            raise BudgetError('unresolved or conflicting spending evidence')
        amount = reserved if charged is None else charged
        if funded is None:
            pilot_spent += amount
        if repo == repository:
            if number == pr:
                pr_spent += amount
            # An uncertain response can still be billed later. Crossing midnight
            # charges both days; it never releases an in-flight reservation.
            if settled is None or started <= day <= settled:
                daily_spent += amount
    return {'repository': repository, 'pr': pr, 'utc_day': day,
            'pilot_remaining_nanodollars': max(0, LIMIT-pilot_spent),
            **({'spending_approval': approval} if approval else {}),
            'pr_committed_nanodollars': pr_spent, 'pilot_limit_nanodollars': LIMIT,
            'pr_limit_nanodollars': cap, 'daily_limit_nanodollars': DAILY_LIMIT,
            'pr_remaining_nanodollars': max(0, cap-pr_spent),
            'daily_remaining_nanodollars': max(0, DAILY_LIMIT-daily_spent)}


def available(allowance):
    return min(allowance['pr_remaining_nanodollars'], allowance['daily_remaining_nanodollars'],
               allowance['pilot_remaining_nanodollars'])


def check(amount, allowance):
    from budget import BudgetError, BudgetExhausted
    if type(amount) is not int or amount < 0:
        raise BudgetError('invalid call reservation')
    if amount > available(allowance):
        raise BudgetExhausted('call reservation exceeds repository policy')
