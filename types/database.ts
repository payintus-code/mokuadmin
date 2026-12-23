import type { GroomingAllocation } from "@/lib/grooming-allocation";

export type BookingStatus = "pending" | "confirmed" | "in_progress" | "done" | "cancelled";
export type BookingType = "grooming" | "hotel";
export type UserRole = "admin" | "staff";

export type StaffOption = {
  id: string;
  full_name: string;
  role: UserRole;
};
export type TransactionType = "income" | "expense";
export type PaymentMethod = "cash" | "promptpay_qr" | "transfer" | "card" | "other";
export type PaymentStatus = "pending" | "paid" | "cancelled";
export type PaymentCollectionType = "none" | "deposit" | "full";
export type TransactionCategory =
  | "service_income"
  | "hotel_income"
  | "product_income"
  | "other_income"
  | "supplies_expense"
  | "wages_expense"
  | "shampoo_expense"
  | "food_expense"
  | "other_expense";

export type Customer = {
  matchedPets?: string[];
  id: string;
  full_name: string;
  phone: string | null;
  facebook_name: string | null;
  note: string | null;
};

export type Pet = {
  id: string;
  customer_id: string;
  name: string;
  species: string;
  breed: string | null;
  weight_kg: number | null;
};

export type Service = {
  id: string;
  name: string;
  category: string;
  duration_minutes: number;
  price: number;
};

export type Room = {
  id: string;
  code: string;
  name: string;
  room_type: string;
  nightly_rate: number;
  max_pets: number;
};

export type DailyScheduleItem = {
  booking_id: string;
  booking_no: string;
  booking_type: BookingType;
  status: BookingStatus;
  payment_status: PaymentStatus;
  start_at: string;
  end_at: string;
  customer_id?: string;
  customer_name: string;
  customer_phone?: string | null;
  pet_name: string;
  room_name: string | null;
  services_summary: string;
  total_amount: number;
};

export type ScheduleMonthSummaryItem = {
  booking_id: string;
  booking_type: BookingType;
  status: BookingStatus;
  start_at: string;
  end_at: string;
};

export type ScheduleCalendarDay = {
  date: string;
  items: DailyScheduleItem[];
};

export type BookingDetailViewModel = {
  receipts: Array<{ payment_date:string; amount:number; payment_method:string }>;
  estimated_amount?: number | null;
  pets: Array<{ id: string; name: string }>;
  booking_id: string;
  booking_no: string;
  booking_type: BookingType;
  status: BookingStatus;
  payment_status: PaymentStatus;
  start_at: string;
  end_at: string;
  customer_id?: string;
  customer_name: string;
  customer_phone: string;
  pet_name: string;
  room_name: string | null;
  services_summary: string;
  total_amount: number;
  note: string | null;
  performed_by: string | null;
  performed_by_name: string | null;
  secondary_performed_by: string | null;
  grooming_allocation: GroomingAllocation | null;
  secondary_performed_by_name: string | null;
  payment: BookingPayment | null;
};

export type BookingFormPet = {
  id: string;
  customer_id: string;
  name: string;
  species: string;
};

export type CashTransaction = {
  id: string;
  transaction_type: TransactionType;
  category: TransactionCategory;
  booking_id: string | null;
  customer_id: string | null;
  title: string;
  pet_name: string | null;
  amount: number;
  payment_method: PaymentMethod;
  transaction_date: string;
  note: string | null;
};

export type ShopSettings = {
  id: number;
  shop_name: string;
  shop_address: string | null;
  shop_phone: string | null;
  promptpay_target: string | null;
  bank_code: string | null;
  bank_name: string | null;
  bank_account_no: string | null;
  bank_account_name: string | null;
  receipt_prefix: string;
};

export type BookingPayment = {
  id: string;
  booking_id: string;
  amount: number;
  method: PaymentMethod;
  status: PaymentStatus;
  reference_no: string | null;
  receipt_no: string | null;
  receipt_issued_at: string | null;
  paid_at: string | null;
  note: string | null;
};

export type CustomerHistoryPet = {
  id: string;
  name: string;
  species: string;
};

export type CustomerHistoryBookingItem = {
  booking_id: string;
  booking_no: string;
  booking_type: BookingType;
  status: BookingStatus;
  payment_status: PaymentStatus;
  start_at: string;
  end_at: string;
  pet_name: string;
  room_name: string | null;
  services_summary: string;
  total_amount: number;
};

export type CustomerHistoryViewModel = {
  id: string;
  full_name: string;
  phone: string | null;
  facebook_name: string | null;
  note: string | null;
  pets: CustomerHistoryPet[];
  grooming_count: number;
  hotel_count: number;
  total_completed_count: number;
  last_service_at: string | null;
  history: CustomerHistoryBookingItem[];
};

export type ReceiptViewModel = {
  staff_names: string[];
  booking_id: string;
  booking_no: string;
  receipt_no: string;
  receipt_issued_at: string;
  shop_name: string;
  shop_address: string | null;
  shop_phone: string | null;
  customer_name: string;
  pet_name: string;
  booking_type: BookingType;
  services_summary: string;
  room_name: string | null;
  total_amount: number;
  payment_method: PaymentMethod;
  paid_at: string;
};

export type MarketingBookingTypeFilter = BookingType | "all";

export type MarketingDashboardFilters = {
  mode: "month" | "range";
  startDate: string;
  endDate: string;
  bookingType: MarketingBookingTypeFilter;
};

export type MarketingKpiSummary = {
  new_customers: number;
  active_customers: number;
  returning_customers: number;
  repeat_customers: number;
  repeat_rate: number;
  completed_bookings: number;
  revenue: number;
  average_order_value: number;
  grooming_bookings: number;
  hotel_bookings: number;
  cancellation_rate: number;
  pending_payment_count: number;
  pending_payment_amount: number;
  income_collected: number;
};

export type MarketingCustomerRow = {
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  facebook_name: string | null;
  booking_count: number;
  total_spend: number;
  average_order_value: number;
  last_booking_at: string | null;
  days_since_last_booking: number | null;
  win_back_segment: "30d" | "60d" | "90d" | null;
  is_at_risk: boolean;
  pet_summary: string;
};

export type MarketingServiceRow = {
  service_name: string;
  quantity: number;
  booking_count: number;
  revenue: number;
  revenue_share: number;
};

export type MarketingRoomRow = {
  room_name: string;
  booking_count: number;
  nights: number;
  revenue: number;
  revenue_share: number;
};

export type MarketingDemandBucket = {
  key: string;
  label: string;
  booking_count: number;
  revenue: number;
  share_of_bookings: number;
};

export type MarketingPaymentMethodRow = {
  payment_method: PaymentMethod;
  amount: number;
  share: number;
};

export type MarketingMixRow = {
  key: string;
  label: string;
  count: number;
  share: number;
};

export type MarketingDashboardViewModel = {
  filters: MarketingDashboardFilters;
  summary: MarketingKpiSummary;
  booking_mix: MarketingMixRow[];
  top_services: MarketingServiceRow[];
  top_rooms: MarketingRoomRow[];
  weekday_demand: MarketingDemandBucket[];
  hour_demand: MarketingDemandBucket[];
  species_mix: MarketingMixRow[];
  breed_mix: MarketingMixRow[];
  payment_methods: MarketingPaymentMethodRow[];
  top_customers_by_spend: MarketingCustomerRow[];
  top_customers_by_frequency: MarketingCustomerRow[];
  win_back_customers: MarketingCustomerRow[];
  at_risk_customers: MarketingCustomerRow[];
};
