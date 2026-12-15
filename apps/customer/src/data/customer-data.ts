import type {
  Bill,
  FeedbackOutcome,
  FeedbackState,
  MenuItem,
  Member,
  Order,
  OrderEvent,
  OrderLine,
  PromoBanner,
  Result,
  SignUpInput,
  TableSession,
} from './types';

/**
 * The one door every diner screen uses to reach data. Today the fixture sits behind it; in P3 a real server does.
 * There is deliberately no method that takes money from the diner.
 */
export interface CustomerData {
  joinByPin(pin: string, deviceId: string): Promise<Result<TableSession>>;
  joinByQr(qrToken: string, deviceId: string): Promise<Result<TableSession>>;
  getMenu(sessionId: string): Promise<Result<MenuItem[]>>;
  /** T-727: the store's active promo banners, first one shown once per session. */
  getBanners(sessionId: string): Promise<Result<PromoBanner[]>>;
  placeOrder(sessionId: string, lines: OrderLine[], clientRequestId: string): Promise<Result<Order>>;
  getOrders(sessionId: string): Promise<Result<Order[]>>;
  getBill(sessionId: string): Promise<Result<Bill>>;
  submitFeedback(
    sessionId: string,
    participantId: string,
    rating: number,
    text: string,
    name?: string,
  ): Promise<Result<FeedbackOutcome>>;
  /** T-731: one feedback per phone per visit; on a reload the screen asks whether this phone already sent it. */
  getFeedbackState(sessionId: string, participantId: string): Promise<Result<FeedbackState>>;
  requestSignUpCode(phone: string): Promise<Result<{ code: string }>>;
  signUp(input: SignUpInput): Promise<Result<Member>>;
  signIn(phone: string, password: string): Promise<Result<Member>>;
  /** Pushes order changes of one session. Returns the unsubscribe function. */
  subscribe(sessionId: string, listener: (event: OrderEvent) => void): () => void;
}
