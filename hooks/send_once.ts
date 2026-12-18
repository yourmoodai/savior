type Candidate = { text: string; session: string; signal: AbortSignal };
type State =
  | { kind: 'empty' }
  | { kind: 'blocked'; candidate: Candidate }
  | { kind: 'sending'; candidate: Candidate };

type SendHost = {
  session(): Promise<string>;
  authorize(): Promise<'qualified' | 'unqualified'>;
  draft(): Promise<{text: string}>;
  submit(request: {text: string; consent: string; asUser: true}): Promise<{drop?: string}>;
};

export class SendOnce {
  private state: State = {kind: 'empty'};
  message = '';

  get action() {
    const offer = this.state;
    if (offer.kind !== 'blocked') return null;
    return {text: offer.candidate.text, send: (host: SendHost) => this.send(offer, host)};
  }
  get status() { return this.state.kind; }

  reset() { this.state = {kind: 'empty'}; this.message = ''; }

  offer(candidate: Candidate) {
    if (candidate.signal.aborted) return;
    this.state = {kind: 'blocked', candidate: {...candidate}};
  }

  private async send(offer: State, host: SendHost) {
    // A queued press belongs to the offer displayed before the next redraw.
    if (this.state !== offer || offer.kind !== 'blocked') return;
    const pending: State = {kind: 'sending', candidate: offer.candidate};
    this.state = pending;
    const {candidate} = pending;
    let delivery: 'not_started' | 'started' = 'not_started';
    const current = () => this.state === pending && !candidate.signal.aborted;
    try {
      if (await host.authorize() !== 'qualified' || !current()) {
        if (this.state === pending) this.message = 'send-once unavailable for this client or session; nothing was sent';
        return;
      }
      const session = await host.session();
      if (!current() || session !== candidate.session) return;
      const draft = await host.draft();
      if (!current()) return;
      // Opening /savior can leave an empty composer. A nonempty newer draft
      // belongs to the user and must never be replaced or submitted here.
      if (draft.text !== '' && draft.text !== candidate.text) {
        this.message = 'the draft changed; nothing was sent; submit the current draft to filter it';
        return;
      }
      this.message = 'sending original once without emotional privacy filtering';
      delivery = 'started';
      const result = await host.submit({text: candidate.text, asUser: true, consent: 'pressed send original once in /savior after a blocked submission'});
      if (this.state !== pending) return;
      this.message = result.drop !== undefined
        ? 'the host refused the send-once submission; check the conversation before retrying'
        : 'the host accepted the unfiltered submission; provider receipt is unverified';
    } catch {
      if (this.state === pending) this.message = delivery === 'started'
        ? 'send-once delivery unknown; check the conversation before retrying'
        : 'send-once preflight failed; nothing was sent; repair local filtering and retry';
    } finally {
      if (this.state === pending) this.state = {kind: 'empty'};
    }
  }
}
