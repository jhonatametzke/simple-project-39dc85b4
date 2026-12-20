export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2"
  }
  public: {
    Tables: {
      audit_logs: {
        Row: {
          action: string
          actor_id: string | null
          actor_type: string
          after: Json | null
          at: string
          before: Json | null
          entity_id: string | null
          entity_type: string | null
          id: string
          ip: unknown
          support_grant_id: string | null
          tenant_id: string | null
          user_agent: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_type: string
          after?: Json | null
          at?: string
          before?: Json | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          ip?: unknown
          support_grant_id?: string | null
          tenant_id?: string | null
          user_agent?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_type?: string
          after?: Json | null
          at?: string
          before?: Json | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          ip?: unknown
          support_grant_id?: string | null
          tenant_id?: string | null
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_support_grant_id_fkey"
            columns: ["support_grant_id"]
            isOneToOne: false
            referencedRelation: "support_access_grants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      branches: {
        Row: {
          city: string | null
          complement: string | null
          created_at: string
          district: string | null
          id: string
          is_active: boolean
          is_default: boolean
          name: string
          number: string | null
          phone: string | null
          postal_code: string | null
          state: string | null
          street: string | null
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          city?: string | null
          complement?: string | null
          created_at?: string
          district?: string | null
          id?: string
          is_active?: boolean
          is_default?: boolean
          name: string
          number?: string | null
          phone?: string | null
          postal_code?: string | null
          state?: string | null
          street?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          city?: string | null
          complement?: string | null
          created_at?: string
          district?: string | null
          id?: string
          is_active?: boolean
          is_default?: boolean
          name?: string
          number?: string | null
          phone?: string | null
          postal_code?: string | null
          state?: string | null
          street?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "branches_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      business_hour_exceptions: {
        Row: {
          branch_id: string
          closed: boolean
          closes_min: number | null
          id: string
          on_date: string
          opens_min: number | null
          reason: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          branch_id: string
          closed?: boolean
          closes_min?: number | null
          id?: string
          on_date: string
          opens_min?: number | null
          reason?: string | null
          tenant_id: string
        }
        Update: {
          branch_id?: string
          closed?: boolean
          closes_min?: number | null
          id?: string
          on_date?: string
          opens_min?: number | null
          reason?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_hour_exceptions_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "business_hour_exceptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      business_hours: {
        Row: {
          branch_id: string
          closes_min: number
          created_at: string
          id: string
          opens_min: number
          tenant_id: string
          weekday: number
        }
        ComputedFields: never
        Insert: {
          branch_id: string
          closes_min: number
          created_at?: string
          id?: string
          opens_min: number
          tenant_id: string
          weekday: number
        }
        Update: {
          branch_id?: string
          closes_min?: number
          created_at?: string
          id?: string
          opens_min?: number
          tenant_id?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "business_hours_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "business_hours_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_closings: {
        Row: {
          adjustments_cents: number
          branch_id: string
          by_method: NonNullable<Json>
          closed_at: string
          closed_by: string
          entries_count: number
          fees_cents: number
          gross_cents: number
          id: string
          net_cents: number
          notes: string | null
          orders_count: number
          period_start: string | null
          refunds_cents: number
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          adjustments_cents: number
          branch_id: string
          by_method?: NonNullable<Json>
          closed_at: string
          closed_by: string
          entries_count: number
          fees_cents: number
          gross_cents: number
          id?: string
          net_cents: number
          notes?: string | null
          orders_count: number
          period_start?: string | null
          refunds_cents: number
          tenant_id: string
        }
        Update: {
          adjustments_cents?: number
          branch_id?: string
          by_method?: NonNullable<Json>
          closed_at?: string
          closed_by?: string
          entries_count?: number
          fees_cents?: number
          gross_cents?: number
          id?: string
          net_cents?: number
          notes?: string | null
          orders_count?: number
          period_start?: string | null
          refunds_cents?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_closings_closed_by_fkey"
            columns: ["closed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_closings_closed_by_fkey"
            columns: ["closed_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_closings_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "cash_closings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      categories: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          is_active: boolean
          name: string
          sort_order: number
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          sort_order?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          sort_order?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      coupon_products: {
        Row: {
          coupon_id: string
          product_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          coupon_id: string
          product_id: string
          tenant_id: string
        }
        Update: {
          coupon_id?: string
          product_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coupon_products_tenant_id_coupon_id_fkey"
            columns: ["tenant_id", "coupon_id"]
            isOneToOne: false
            referencedRelation: "coupons"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "coupon_products_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_products_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      coupon_redemptions: {
        Row: {
          coupon_id: string
          created_at: string
          customer_id: string | null
          discount_cents: number
          id: string
          order_id: string
          redeemed_at: string | null
          released_at: string | null
          status: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          coupon_id: string
          created_at?: string
          customer_id?: string | null
          discount_cents: number
          id?: string
          order_id: string
          redeemed_at?: string | null
          released_at?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          coupon_id?: string
          created_at?: string
          customer_id?: string | null
          discount_cents?: number
          id?: string
          order_id?: string
          redeemed_at?: string | null
          released_at?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coupon_redemptions_tenant_id_coupon_id_fkey"
            columns: ["tenant_id", "coupon_id"]
            isOneToOne: false
            referencedRelation: "coupons"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "coupon_redemptions_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "coupon_redemptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "coupon_redemptions_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      coupons: {
        Row: {
          archived_at: string | null
          channels: string[]
          code: string
          created_at: string
          created_by: string | null
          description: string | null
          ends_at: string | null
          first_order_only: boolean
          id: string
          is_active: boolean
          kind: string
          max_discount_cents: number | null
          max_uses: number | null
          max_uses_per_customer: number | null
          min_order_cents: number
          starts_at: string | null
          tenant_id: string
          updated_at: string
          value: number
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          channels?: string[]
          code: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          ends_at?: string | null
          first_order_only?: boolean
          id?: string
          is_active?: boolean
          kind: string
          max_discount_cents?: number | null
          max_uses?: number | null
          max_uses_per_customer?: number | null
          min_order_cents?: number
          starts_at?: string | null
          tenant_id: string
          updated_at?: string
          value: number
        }
        Update: {
          archived_at?: string | null
          channels?: string[]
          code?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          ends_at?: string | null
          first_order_only?: boolean
          id?: string
          is_active?: boolean
          kind?: string
          max_discount_cents?: number | null
          max_uses?: number | null
          max_uses_per_customer?: number | null
          min_order_cents?: number
          starts_at?: string | null
          tenant_id?: string
          updated_at?: string
          value?: number
        }
        Relationships: [
          {
            foreignKeyName: "coupons_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupons_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupons_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_addresses: {
        Row: {
          archived_at: string | null
          city: string
          complement: string | null
          created_at: string
          customer_id: string
          delivery_zone_id: string | null
          district: string
          id: string
          is_default: boolean
          label: string | null
          number: string | null
          postal_code: string | null
          reference: string | null
          state: string
          street: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          city: string
          complement?: string | null
          created_at?: string
          customer_id: string
          delivery_zone_id?: string | null
          district: string
          id?: string
          is_default?: boolean
          label?: string | null
          number?: string | null
          postal_code?: string | null
          reference?: string | null
          state: string
          street: string
          tenant_id: string
        }
        Update: {
          archived_at?: string | null
          city?: string
          complement?: string | null
          created_at?: string
          customer_id?: string
          delivery_zone_id?: string | null
          district?: string
          id?: string
          is_default?: boolean
          label?: string | null
          number?: string | null
          postal_code?: string | null
          reference?: string | null
          state?: string
          street?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_addresses_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "customer_addresses_tenant_id_delivery_zone_id_fkey"
            columns: ["tenant_id", "delivery_zone_id"]
            isOneToOne: false
            referencedRelation: "delivery_zones"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "customer_addresses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_consents: {
        Row: {
          customer_id: string
          granted_at: string
          id: string
          policy_version: string | null
          purpose: string
          revoked_at: string | null
          source: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          customer_id: string
          granted_at?: string
          id?: string
          policy_version?: string | null
          purpose: string
          revoked_at?: string | null
          source?: string
          tenant_id: string
        }
        Update: {
          customer_id?: string
          granted_at?: string
          id?: string
          policy_version?: string | null
          purpose?: string
          revoked_at?: string | null
          source?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_consents_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "customer_consents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_preferences: {
        Row: {
          customer_id: string
          key: string
          tenant_id: string
          value: string
        }
        ComputedFields: never
        Insert: {
          customer_id: string
          key: string
          tenant_id: string
          value: string
        }
        Update: {
          customer_id?: string
          key?: string
          tenant_id?: string
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_preferences_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "customer_preferences_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          anonymized_at: string | null
          created_at: string
          email: string | null
          id: string
          name: string
          phone: string | null
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          anonymized_at?: string | null
          created_at?: string
          email?: string | null
          id?: string
          name: string
          phone?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          anonymized_at?: string | null
          created_at?: string
          email?: string | null
          id?: string
          name?: string
          phone?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      data_subject_requests: {
        Row: {
          closed_at: string | null
          customer_id: string
          handled_by: string | null
          id: string
          note: string | null
          opened_at: string
          status: string
          tenant_id: string
          type: string
        }
        ComputedFields: never
        Insert: {
          closed_at?: string | null
          customer_id: string
          handled_by?: string | null
          id?: string
          note?: string | null
          opened_at?: string
          status?: string
          tenant_id: string
          type: string
        }
        Update: {
          closed_at?: string | null
          customer_id?: string
          handled_by?: string | null
          id?: string
          note?: string | null
          opened_at?: string
          status?: string
          tenant_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "data_subject_requests_handled_by_fkey"
            columns: ["handled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "data_subject_requests_handled_by_fkey"
            columns: ["handled_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "data_subject_requests_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "data_subject_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      deliveries: {
        Row: {
          address_snapshot: NonNullable<Json>
          assigned_at: string | null
          branch_id: string
          created_at: string
          delivered_at: string | null
          driver_id: string | null
          fee_cents: number
          id: string
          left_at: string | null
          modality: string
          order_id: string
          problem_at: string | null
          problem_from: string | null
          promised_at: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          address_snapshot: NonNullable<Json>
          assigned_at?: string | null
          branch_id: string
          created_at?: string
          delivered_at?: string | null
          driver_id?: string | null
          fee_cents: number
          id?: string
          left_at?: string | null
          modality?: string
          order_id: string
          problem_at?: string | null
          problem_from?: string | null
          promised_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          address_snapshot?: NonNullable<Json>
          assigned_at?: string | null
          branch_id?: string
          created_at?: string
          delivered_at?: string | null
          driver_id?: string | null
          fee_cents?: number
          id?: string
          left_at?: string | null
          modality?: string
          order_id?: string
          problem_at?: string | null
          problem_from?: string | null
          promised_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deliveries_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "deliveries_tenant_id_driver_id_fkey"
            columns: ["tenant_id", "driver_id"]
            isOneToOne: false
            referencedRelation: "delivery_drivers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "deliveries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deliveries_tenant_id_order_id_modality_fkey"
            columns: ["tenant_id", "order_id", "modality"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id", "modality"]
          },
          {
            foreignKeyName: "deliveries_tenant_id_order_id_modality_fkey"
            columns: ["tenant_id", "order_id", "modality"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id", "modality"]
          },
        ]
      }
      delivery_drivers: {
        Row: {
          archived_at: string | null
          created_at: string
          document: string | null
          id: string
          is_active: boolean
          name: string
          notes: string | null
          phone: string | null
          tenant_id: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          created_at?: string
          document?: string | null
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          phone?: string | null
          tenant_id: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          document?: string | null
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          phone?: string | null
          tenant_id?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "delivery_drivers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_drivers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_drivers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
        ]
      }
      delivery_fees: {
        Row: {
          created_by: string | null
          fee_cents: number
          free_above_cents: number | null
          id: string
          min_order_cents: number
          tenant_id: string
          valid_from: string
          valid_to: string | null
          zone_id: string
        }
        ComputedFields: never
        Insert: {
          created_by?: string | null
          fee_cents: number
          free_above_cents?: number | null
          id?: string
          min_order_cents?: number
          tenant_id: string
          valid_from?: string
          valid_to?: string | null
          zone_id: string
        }
        Update: {
          created_by?: string | null
          fee_cents?: number
          free_above_cents?: number | null
          id?: string
          min_order_cents?: number
          tenant_id?: string
          valid_from?: string
          valid_to?: string | null
          zone_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "delivery_fees_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_fees_tenant_id_zone_id_fkey"
            columns: ["tenant_id", "zone_id"]
            isOneToOne: false
            referencedRelation: "delivery_zones"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      delivery_incidents: {
        Row: {
          created_at: string
          delivery_id: string
          description: string
          id: string
          reported_by: string | null
          resolution: string | null
          resolved_at: string | null
          resolved_by: string | null
          tenant_id: string
          type: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          delivery_id: string
          description: string
          id?: string
          reported_by?: string | null
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          tenant_id: string
          type: string
        }
        Update: {
          created_at?: string
          delivery_id?: string
          description?: string
          id?: string
          reported_by?: string | null
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          tenant_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "delivery_incidents_reported_by_fkey"
            columns: ["reported_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_incidents_reported_by_fkey"
            columns: ["reported_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_incidents_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_incidents_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_incidents_tenant_id_delivery_id_fkey"
            columns: ["tenant_id", "delivery_id"]
            isOneToOne: false
            referencedRelation: "deliveries"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "delivery_incidents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      delivery_status_history: {
        Row: {
          actor_id: string | null
          created_at: string
          delivery_id: string
          driver_id: string | null
          from_status: string | null
          id: string
          note: string | null
          tenant_id: string
          to_status: string
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          created_at?: string
          delivery_id: string
          driver_id?: string | null
          from_status?: string | null
          id?: string
          note?: string | null
          tenant_id: string
          to_status: string
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          delivery_id?: string
          driver_id?: string | null
          from_status?: string | null
          id?: string
          note?: string | null
          tenant_id?: string
          to_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "delivery_status_history_tenant_id_delivery_id_fkey"
            columns: ["tenant_id", "delivery_id"]
            isOneToOne: false
            referencedRelation: "deliveries"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "delivery_status_history_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      delivery_zones: {
        Row: {
          branch_id: string
          created_at: string
          districts: string[]
          id: string
          is_active: boolean
          kind: string
          name: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          branch_id: string
          created_at?: string
          districts: string[]
          id?: string
          is_active?: boolean
          kind?: string
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          branch_id?: string
          created_at?: string
          districts?: string[]
          id?: string
          is_active?: boolean
          kind?: string
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "delivery_zones_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "delivery_zones_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_cursors: {
        Row: {
          branch_id: string
          last_closing_at: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          branch_id: string
          last_closing_at?: string | null
          tenant_id: string
        }
        Update: {
          branch_id?: string
          last_closing_at?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "finance_cursors_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: true
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "finance_cursors_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      financial_transactions: {
        Row: {
          amount_cents: number
          branch_id: string
          created_by: string | null
          id: string
          kind: string
          local_date: string
          method: string | null
          occurred_at: string
          order_id: string | null
          payment_id: string | null
          reason: string | null
          refund_id: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          branch_id: string
          created_by?: string | null
          id?: string
          kind: string
          local_date: string
          method?: string | null
          occurred_at: string
          order_id?: string | null
          payment_id?: string | null
          reason?: string | null
          refund_id?: string | null
          tenant_id: string
        }
        Update: {
          amount_cents?: number
          branch_id?: string
          created_by?: string | null
          id?: string
          kind?: string
          local_date?: string
          method?: string | null
          occurred_at?: string
          order_id?: string | null
          payment_id?: string | null
          reason?: string | null
          refund_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_transactions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_transactions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_transactions_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "financial_transactions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_transactions_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "financial_transactions_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "financial_transactions_tenant_id_payment_id_fkey"
            columns: ["tenant_id", "payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "financial_transactions_tenant_id_refund_id_fkey"
            columns: ["tenant_id", "refund_id"]
            isOneToOne: false
            referencedRelation: "refunds"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      inventory_balances: {
        Row: {
          branch_id: string
          item_id: string
          quantity: number
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          branch_id: string
          item_id: string
          quantity?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          branch_id?: string
          item_id?: string
          quantity?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_balances_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "inventory_balances_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_balances_tenant_id_item_id_fkey"
            columns: ["tenant_id", "item_id"]
            isOneToOne: false
            referencedRelation: "inventory_items"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      inventory_items: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          is_active: boolean
          min_quantity: number
          name: string
          tenant_id: string
          unit: string
          unit_cost_cents: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          min_quantity?: number
          name: string
          tenant_id: string
          unit: string
          unit_cost_cents?: number | null
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          min_quantity?: number
          name?: string
          tenant_id?: string
          unit?: string
          unit_cost_cents?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_movements: {
        Row: {
          balance_after: number
          branch_id: string
          created_at: string
          id: string
          item_id: string
          kind: string
          order_id: string | null
          quantity: number
          reason: string | null
          tenant_id: string
          unit_cost_cents: number | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          balance_after: number
          branch_id: string
          created_at?: string
          id?: string
          item_id: string
          kind: string
          order_id?: string | null
          quantity: number
          reason?: string | null
          tenant_id: string
          unit_cost_cents?: number | null
          user_id?: string | null
        }
        Update: {
          balance_after?: number
          branch_id?: string
          created_at?: string
          id?: string
          item_id?: string
          kind?: string
          order_id?: string | null
          quantity?: number
          reason?: string | null
          tenant_id?: string
          unit_cost_cents?: number | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_movements_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_movements_tenant_id_item_id_fkey"
            columns: ["tenant_id", "item_id"]
            isOneToOne: false
            referencedRelation: "inventory_items"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_movements_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
        ]
      }
      kitchen_events: {
        Row: {
          at: string
          branch_id: string
          id: string
          note: string | null
          order_id: string
          tenant_id: string
          type: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          at?: string
          branch_id: string
          id?: string
          note?: string | null
          order_id: string
          tenant_id: string
          type: string
          user_id?: string | null
        }
        Update: {
          at?: string
          branch_id?: string
          id?: string
          note?: string | null
          order_id?: string
          tenant_id?: string
          type?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kitchen_events_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "kitchen_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kitchen_events_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "kitchen_events_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "kitchen_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kitchen_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
        ]
      }
      message_logs: {
        Row: {
          attempts: number
          body: string | null
          branch_id: string
          channel: string
          created_at: string
          customer_id: string | null
          dedupe_key: string
          event: string
          id: string
          last_error: string | null
          mode: string
          next_attempt_at: string
          order_id: string
          provider_message_id: string | null
          sent_at: string | null
          sent_by: string | null
          skip_reason: string | null
          status: string
          tenant_id: string
          to_phone: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          body?: string | null
          branch_id: string
          channel?: string
          created_at?: string
          customer_id?: string | null
          dedupe_key: string
          event: string
          id?: string
          last_error?: string | null
          mode: string
          next_attempt_at?: string
          order_id: string
          provider_message_id?: string | null
          sent_at?: string | null
          sent_by?: string | null
          skip_reason?: string | null
          status?: string
          tenant_id: string
          to_phone?: string | null
        }
        Update: {
          attempts?: number
          body?: string | null
          branch_id?: string
          channel?: string
          created_at?: string
          customer_id?: string | null
          dedupe_key?: string
          event?: string
          id?: string
          last_error?: string | null
          mode?: string
          next_attempt_at?: string
          order_id?: string
          provider_message_id?: string | null
          sent_at?: string | null
          sent_by?: string | null
          skip_reason?: string | null
          status?: string
          tenant_id?: string
          to_phone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "message_logs_sent_by_fkey"
            columns: ["sent_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_logs_sent_by_fkey"
            columns: ["sent_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_logs_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "message_logs_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "message_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_logs_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "message_logs_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      message_templates: {
        Row: {
          body: string
          channel: string
          created_at: string
          event: string
          id: string
          is_active: boolean
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          body: string
          channel?: string
          created_at?: string
          event: string
          id?: string
          is_active?: boolean
          tenant_id: string
          updated_at?: string
        }
        Update: {
          body?: string
          channel?: string
          created_at?: string
          event?: string
          id?: string
          is_active?: boolean
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "message_templates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_reads: {
        Row: {
          notification_id: string
          read_at: string
          tenant_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          notification_id: string
          read_at?: string
          tenant_id: string
          user_id: string
        }
        Update: {
          notification_id?: string
          read_at?: string
          tenant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_reads_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_reads_tenant_id_notification_id_fkey"
            columns: ["tenant_id", "notification_id"]
            isOneToOne: false
            referencedRelation: "notifications"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "notification_reads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_reads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          branch_id: string | null
          created_at: string
          dedupe_key: string
          id: string
          ref_id: string | null
          ref_type: string | null
          required_permission: string
          resolved_at: string | null
          severity: string
          tenant_id: string
          title: string
          type: string
        }
        ComputedFields: never
        Insert: {
          branch_id?: string | null
          created_at?: string
          dedupe_key: string
          id?: string
          ref_id?: string | null
          ref_type?: string | null
          required_permission: string
          resolved_at?: string | null
          severity?: string
          tenant_id: string
          title: string
          type: string
        }
        Update: {
          branch_id?: string | null
          created_at?: string
          dedupe_key?: string
          id?: string
          ref_id?: string | null
          ref_type?: string | null
          required_permission?: string
          resolved_at?: string | null
          severity?: string
          tenant_id?: string
          title?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_required_permission_fkey"
            columns: ["required_permission"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "notifications_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "notifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      order_cancellations: {
        Row: {
          created_at: string
          decided_by: string | null
          id: string
          kind: string
          order_id: string
          reason_code: string | null
          reason_text: string | null
          refund_id: string | null
          refund_policy_applied: string
          requested_by: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          decided_by?: string | null
          id?: string
          kind: string
          order_id: string
          reason_code?: string | null
          reason_text?: string | null
          refund_id?: string | null
          refund_policy_applied?: string
          requested_by?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          decided_by?: string | null
          id?: string
          kind?: string
          order_id?: string
          reason_code?: string | null
          reason_text?: string | null
          refund_id?: string | null
          refund_policy_applied?: string
          requested_by?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_cancellations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_cancellations_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_cancellations_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_cancellations_tenant_id_refund_id_fkey"
            columns: ["tenant_id", "refund_id"]
            isOneToOne: false
            referencedRelation: "refunds"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      order_item_options: {
        Row: {
          group_name_snapshot: string
          id: string
          option_id: string | null
          option_name_snapshot: string
          order_item_id: string
          price_delta_cents: number
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          group_name_snapshot: string
          id?: string
          option_id?: string | null
          option_name_snapshot: string
          order_item_id: string
          price_delta_cents?: number
          tenant_id: string
        }
        Update: {
          group_name_snapshot?: string
          id?: string
          option_id?: string | null
          option_name_snapshot?: string
          order_item_id?: string
          price_delta_cents?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_item_options_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_item_options_tenant_id_option_id_fkey"
            columns: ["tenant_id", "option_id"]
            isOneToOne: false
            referencedRelation: "product_options"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_item_options_tenant_id_order_item_id_fkey"
            columns: ["tenant_id", "order_item_id"]
            isOneToOne: false
            referencedRelation: "order_items"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      order_items: {
        Row: {
          id: string
          line_total_cents: number
          name_snapshot: string
          notes: string | null
          options_total_cents: number
          order_id: string
          product_id: string | null
          quantity: number
          tenant_id: string
          unit_price_cents: number
        }
        ComputedFields: never
        Insert: {
          id?: string
          line_total_cents: number
          name_snapshot: string
          notes?: string | null
          options_total_cents?: number
          order_id: string
          product_id?: string | null
          quantity: number
          tenant_id: string
          unit_price_cents: number
        }
        Update: {
          id?: string
          line_total_cents?: number
          name_snapshot?: string
          notes?: string | null
          options_total_cents?: number
          order_id?: string
          product_id?: string | null
          quantity?: number
          tenant_id?: string
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "order_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_items_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_items_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      order_notes: {
        Row: {
          author_id: string
          body: string
          created_at: string
          id: string
          order_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          author_id: string
          body: string
          created_at?: string
          id?: string
          order_id: string
          tenant_id: string
        }
        Update: {
          author_id?: string
          body?: string
          created_at?: string
          id?: string
          order_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_notes_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_notes_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_notes_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_notes_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      order_sequences: {
        Row: {
          branch_id: string
          last_number: number
          local_date: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          branch_id: string
          last_number?: number
          local_date: string
          tenant_id: string
        }
        Update: {
          branch_id?: string
          last_number?: number
          local_date?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_sequences_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_sequences_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      order_status_history: {
        Row: {
          actor_id: string | null
          actor_type: string
          created_at: string
          from_status: string | null
          id: string
          order_id: string
          reason: string | null
          tenant_id: string
          to_status: string
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          actor_type: string
          created_at?: string
          from_status?: string | null
          id?: string
          order_id: string
          reason?: string | null
          tenant_id: string
          to_status: string
        }
        Update: {
          actor_id?: string | null
          actor_type?: string
          created_at?: string
          from_status?: string | null
          id?: string
          order_id?: string
          reason?: string | null
          tenant_id?: string
          to_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_status_history_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_status_history_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "order_status_history_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      orders: {
        Row: {
          address_snapshot: Json | null
          attended_by: string | null
          branch_id: string
          cancelled_at: string | null
          channel: string
          checkout_token: string | null
          completed_at: string | null
          confirmed_at: string | null
          coupon_id: string | null
          created_at: string
          customer_id: string | null
          customer_snapshot: NonNullable<Json>
          delivery_fee_cents: number
          discount_cents: number
          display_number: number
          id: string
          local_date: string
          modality: string
          notes: string | null
          out_for_delivery_at: string | null
          paid_at: string | null
          payment_reference: string
          preparing_at: string | null
          promised_at: string | null
          public_token: string
          ready_at: string | null
          scheduled_for: string | null
          status: string
          subtotal_cents: number
          tenant_id: string
          total_cents: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          address_snapshot?: Json | null
          attended_by?: string | null
          branch_id: string
          cancelled_at?: string | null
          channel: string
          checkout_token?: string | null
          completed_at?: string | null
          confirmed_at?: string | null
          coupon_id?: string | null
          created_at?: string
          customer_id?: string | null
          customer_snapshot: NonNullable<Json>
          delivery_fee_cents?: number
          discount_cents?: number
          display_number: number
          id?: string
          local_date: string
          modality: string
          notes?: string | null
          out_for_delivery_at?: string | null
          paid_at?: string | null
          payment_reference: string
          preparing_at?: string | null
          promised_at?: string | null
          public_token: string
          ready_at?: string | null
          scheduled_for?: string | null
          status?: string
          subtotal_cents: number
          tenant_id: string
          total_cents: number
          updated_at?: string
        }
        Update: {
          address_snapshot?: Json | null
          attended_by?: string | null
          branch_id?: string
          cancelled_at?: string | null
          channel?: string
          checkout_token?: string | null
          completed_at?: string | null
          confirmed_at?: string | null
          coupon_id?: string | null
          created_at?: string
          customer_id?: string | null
          customer_snapshot?: NonNullable<Json>
          delivery_fee_cents?: number
          discount_cents?: number
          display_number?: number
          id?: string
          local_date?: string
          modality?: string
          notes?: string | null
          out_for_delivery_at?: string | null
          paid_at?: string | null
          payment_reference?: string
          preparing_at?: string | null
          promised_at?: string | null
          public_token?: string
          ready_at?: string | null
          scheduled_for?: string | null
          status?: string
          subtotal_cents?: number
          tenant_id?: string
          total_cents?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_attended_by_fkey"
            columns: ["attended_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_attended_by_fkey"
            columns: ["attended_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_coupon_id_fkey"
            columns: ["tenant_id", "coupon_id"]
            isOneToOne: false
            referencedRelation: "coupons"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payments: {
        Row: {
          amount_cents: number
          approved_at: string | null
          change_for_cents: number | null
          created_at: string
          currency: string
          id: string
          late: boolean
          method: string
          net_cents: number | null
          order_id: string
          provider_fee_cents: number
          reference: string
          refunded_cents: number
          status: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          approved_at?: string | null
          change_for_cents?: number | null
          created_at?: string
          currency?: string
          id?: string
          late?: boolean
          method: string
          net_cents?: number | null
          order_id: string
          provider_fee_cents?: number
          reference: string
          refunded_cents?: number
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          approved_at?: string | null
          change_for_cents?: number | null
          created_at?: string
          currency?: string
          id?: string
          late?: boolean
          method?: string
          net_cents?: number | null
          order_id?: string
          provider_fee_cents?: number
          reference?: string
          refunded_cents?: number
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "payments_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      permissions: {
        Row: {
          description: string
          key: string
        }
        ComputedFields: never
        Insert: {
          description: string
          key: string
        }
        Update: {
          description?: string
          key?: string
        }
        Relationships: []
      }
      plans: {
        Row: {
          created_at: string
          description: string | null
          features: NonNullable<Json>
          id: string
          is_active: boolean
          key: string
          limits: NonNullable<Json>
          name: string
          price_cents: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string | null
          features?: NonNullable<Json>
          id?: string
          is_active?: boolean
          key: string
          limits?: NonNullable<Json>
          name: string
          price_cents?: number | null
        }
        Update: {
          created_at?: string
          description?: string | null
          features?: NonNullable<Json>
          id?: string
          is_active?: boolean
          key?: string
          limits?: NonNullable<Json>
          name?: string
          price_cents?: number | null
        }
        Relationships: []
      }
      platform_admins: {
        Row: {
          created_at: string
          level: string
          mfa_required: boolean
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          level?: string
          mfa_required?: boolean
          user_id: string
        }
        Update: {
          created_at?: string
          level?: string
          mfa_required?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_admins_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_admins_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
        ]
      }
      product_availability: {
        Row: {
          branch_id: string | null
          created_at: string
          id: string
          is_available: boolean
          paused_until: string | null
          product_id: string
          tenant_id: string
          time_from_min: number | null
          time_to_min: number | null
          weekdays: number[] | null
        }
        ComputedFields: never
        Insert: {
          branch_id?: string | null
          created_at?: string
          id?: string
          is_available?: boolean
          paused_until?: string | null
          product_id: string
          tenant_id: string
          time_from_min?: number | null
          time_to_min?: number | null
          weekdays?: number[] | null
        }
        Update: {
          branch_id?: string | null
          created_at?: string
          id?: string
          is_available?: boolean
          paused_until?: string | null
          product_id?: string
          tenant_id?: string
          time_from_min?: number | null
          time_to_min?: number | null
          weekdays?: number[] | null
        }
        Relationships: [
          {
            foreignKeyName: "product_availability_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "product_availability_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_availability_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      product_images: {
        Row: {
          alt: string | null
          created_at: string
          id: string
          product_id: string
          sort_order: number
          storage_path: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          alt?: string | null
          created_at?: string
          id?: string
          product_id: string
          sort_order?: number
          storage_path: string
          tenant_id: string
        }
        Update: {
          alt?: string | null
          created_at?: string
          id?: string
          product_id?: string
          sort_order?: number
          storage_path?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_images_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_images_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      product_option_groups: {
        Row: {
          id: string
          max_choices: number
          min_choices: number
          name: string
          product_id: string
          role: string
          sort_order: number
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          max_choices?: number
          min_choices?: number
          name: string
          product_id: string
          role?: string
          sort_order?: number
          tenant_id: string
        }
        Update: {
          id?: string
          max_choices?: number
          min_choices?: number
          name?: string
          product_id?: string
          role?: string
          sort_order?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_option_groups_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_option_groups_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      product_options: {
        Row: {
          group_id: string
          id: string
          is_available: boolean
          is_default: boolean
          name: string
          price_delta_cents: number
          sort_order: number
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          group_id: string
          id?: string
          is_available?: boolean
          is_default?: boolean
          name: string
          price_delta_cents?: number
          sort_order?: number
          tenant_id: string
        }
        Update: {
          group_id?: string
          id?: string
          is_available?: boolean
          is_default?: boolean
          name?: string
          price_delta_cents?: number
          sort_order?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_options_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_options_tenant_id_group_id_fkey"
            columns: ["tenant_id", "group_id"]
            isOneToOne: false
            referencedRelation: "product_option_groups"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      product_prices: {
        Row: {
          branch_id: string | null
          created_by: string | null
          id: string
          price_cents: number
          product_id: string
          tenant_id: string
          valid_from: string
          valid_to: string | null
        }
        ComputedFields: never
        Insert: {
          branch_id?: string | null
          created_by?: string | null
          id?: string
          price_cents: number
          product_id: string
          tenant_id: string
          valid_from?: string
          valid_to?: string | null
        }
        Update: {
          branch_id?: string | null
          created_by?: string | null
          id?: string
          price_cents?: number
          product_id?: string
          tenant_id?: string
          valid_from?: string
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "product_prices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_prices_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      products: {
        Row: {
          archived_at: string | null
          category_id: string
          created_at: string
          description: string | null
          id: string
          is_featured: boolean
          kind: string
          name: string
          prep_time_min: number | null
          sort_order: number
          status: string
          stock_mode: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          category_id: string
          created_at?: string
          description?: string | null
          id?: string
          is_featured?: boolean
          kind?: string
          name: string
          prep_time_min?: number | null
          sort_order?: number
          status?: string
          stock_mode?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          category_id?: string
          created_at?: string
          description?: string | null
          id?: string
          is_featured?: boolean
          kind?: string
          name?: string
          prep_time_min?: number | null
          sort_order?: number
          status?: string
          stock_mode?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_tenant_id_category_id_fkey"
            columns: ["tenant_id", "category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "products_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      recipe_items: {
        Row: {
          created_at: string
          id: string
          item_id: string
          option_id: string | null
          product_id: string
          quantity: number
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          item_id: string
          option_id?: string | null
          product_id: string
          quantity: number
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          item_id?: string
          option_id?: string | null
          product_id?: string
          quantity?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "recipe_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recipe_items_tenant_id_item_id_fkey"
            columns: ["tenant_id", "item_id"]
            isOneToOne: false
            referencedRelation: "inventory_items"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "recipe_items_tenant_id_option_id_fkey"
            columns: ["tenant_id", "option_id"]
            isOneToOne: false
            referencedRelation: "product_options"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "recipe_items_tenant_id_product_id_fkey"
            columns: ["tenant_id", "product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      refunds: {
        Row: {
          amount_cents: number
          completed_at: string | null
          created_at: string
          failed_at: string | null
          failure_reason: string | null
          id: string
          idempotency_key: string
          order_id: string
          payment_id: string
          provider_refund_id: string | null
          reason: string
          requested_by: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          completed_at?: string | null
          created_at?: string
          failed_at?: string | null
          failure_reason?: string | null
          id?: string
          idempotency_key: string
          order_id: string
          payment_id: string
          provider_refund_id?: string | null
          reason: string
          requested_by?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          completed_at?: string | null
          created_at?: string
          failed_at?: string | null
          failure_reason?: string | null
          id?: string
          idempotency_key?: string
          order_id?: string
          payment_id?: string
          provider_refund_id?: string | null
          reason?: string
          requested_by?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "refunds_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refunds_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refunds_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refunds_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "refunds_tenant_id_order_id_fkey"
            columns: ["tenant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders_visible"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "refunds_tenant_id_payment_id_fkey"
            columns: ["tenant_id", "payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["tenant_id", "id"]
          },
        ]
      }
      role_permissions: {
        Row: {
          permission_key: string
          role_id: string
        }
        ComputedFields: never
        Insert: {
          permission_key: string
          role_id: string
        }
        Update: {
          permission_key?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_permissions_permission_key_fkey"
            columns: ["permission_key"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          created_at: string
          id: string
          key: string
          name: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          key: string
          name: string
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          key?: string
          name?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "roles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      subscriptions: {
        Row: {
          cancelled_at: string | null
          created_at: string
          current_period_end: string | null
          id: string
          plan_id: string
          status: string
          tenant_id: string
          trial_ends_at: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          cancelled_at?: string | null
          created_at?: string
          current_period_end?: string | null
          id?: string
          plan_id: string
          status?: string
          tenant_id: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Update: {
          cancelled_at?: string | null
          created_at?: string
          current_period_end?: string | null
          id?: string
          plan_id?: string
          status?: string
          tenant_id?: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      support_access_grants: {
        Row: {
          admin_user_id: string
          created_at: string
          expires_at: string
          granted_by: string | null
          id: string
          reason: string
          revoked_at: string | null
          scope: string[]
          starts_at: string
          tenant_id: string
          ticket_ref: string | null
        }
        ComputedFields: never
        Insert: {
          admin_user_id: string
          created_at?: string
          expires_at: string
          granted_by?: string | null
          id?: string
          reason: string
          revoked_at?: string | null
          scope?: string[]
          starts_at?: string
          tenant_id: string
          ticket_ref?: string | null
        }
        Update: {
          admin_user_id?: string
          created_at?: string
          expires_at?: string
          granted_by?: string | null
          id?: string
          reason?: string
          revoked_at?: string | null
          scope?: string[]
          starts_at?: string
          tenant_id?: string
          ticket_ref?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "support_access_grants_admin_user_id_fkey"
            columns: ["admin_user_id"]
            isOneToOne: false
            referencedRelation: "platform_admins"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "support_access_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_access_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_access_grants_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      system_events: {
        Row: {
          correlation_id: string | null
          created_at: string
          event_type: string
          id: string
          level: string
          payload: NonNullable<Json>
          source: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          correlation_id?: string | null
          created_at?: string
          event_type: string
          id?: string
          level?: string
          payload?: NonNullable<Json>
          source: string
          tenant_id?: string | null
        }
        Update: {
          correlation_id?: string | null
          created_at?: string
          event_type?: string
          id?: string
          level?: string
          payload?: NonNullable<Json>
          source?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "system_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_memberships: {
        Row: {
          branch_id: string | null
          created_at: string
          id: string
          invited_by: string | null
          role_id: string
          status: string
          tenant_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          branch_id?: string | null
          created_at?: string
          id?: string
          invited_by?: string | null
          role_id: string
          status?: string
          tenant_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          branch_id?: string | null
          created_at?: string
          id?: string
          invited_by?: string | null
          role_id?: string
          status?: string
          tenant_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_memberships_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_memberships_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_memberships_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_memberships_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "tenant_memberships_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_memberships_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_memberships_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_settings: {
        Row: {
          accept_mode: string
          accept_timeout_minutes: number
          banner_path: string | null
          confirm_expire_minutes: number
          contact_phone: string | null
          created_at: string
          delivery_time_min: number
          description: string | null
          late_threshold_min: number
          logo_path: string | null
          min_order_cents: number
          modalities_enabled: string[]
          payment_methods_enabled: string[]
          prep_time_min: number
          public_base_url: string | null
          retention_months: number | null
          store_paused: boolean
          storefront_unconfirmed_per_hour: number
          tenant_id: string
          updated_at: string
          whatsapp_phone: string | null
        }
        ComputedFields: never
        Insert: {
          accept_mode?: string
          accept_timeout_minutes?: number
          banner_path?: string | null
          confirm_expire_minutes?: number
          contact_phone?: string | null
          created_at?: string
          delivery_time_min?: number
          description?: string | null
          late_threshold_min?: number
          logo_path?: string | null
          min_order_cents?: number
          modalities_enabled?: string[]
          payment_methods_enabled?: string[]
          prep_time_min?: number
          public_base_url?: string | null
          retention_months?: number | null
          store_paused?: boolean
          storefront_unconfirmed_per_hour?: number
          tenant_id: string
          updated_at?: string
          whatsapp_phone?: string | null
        }
        Update: {
          accept_mode?: string
          accept_timeout_minutes?: number
          banner_path?: string | null
          confirm_expire_minutes?: number
          contact_phone?: string | null
          created_at?: string
          delivery_time_min?: number
          description?: string | null
          late_threshold_min?: number
          logo_path?: string | null
          min_order_cents?: number
          modalities_enabled?: string[]
          payment_methods_enabled?: string[]
          prep_time_min?: number
          public_base_url?: string | null
          retention_months?: number | null
          store_paused?: boolean
          storefront_unconfirmed_per_hour?: number
          tenant_id?: string
          updated_at?: string
          whatsapp_phone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          activated_at: string | null
          archived_at: string | null
          created_at: string
          document: string | null
          id: string
          legal_name: string | null
          name: string
          slug: string
          status: string
          suspended_at: string | null
          suspended_reason: string | null
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          activated_at?: string | null
          archived_at?: string | null
          created_at?: string
          document?: string | null
          id?: string
          legal_name?: string | null
          name: string
          slug: string
          status?: string
          suspended_at?: string | null
          suspended_reason?: string | null
          timezone?: string
          updated_at?: string
        }
        Update: {
          activated_at?: string | null
          archived_at?: string | null
          created_at?: string
          document?: string | null
          id?: string
          legal_name?: string | null
          name?: string
          slug?: string
          status?: string
          suspended_at?: string | null
          suspended_reason?: string | null
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      users: {
        Row: {
          avatar_path: string | null
          created_at: string
          id: string
          name: string
          phone: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_path?: string | null
          created_at?: string
          id: string
          name?: string
          phone?: string | null
          updated_at?: string
        }
        Update: {
          avatar_path?: string | null
          created_at?: string
          id?: string
          name?: string
          phone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      whatsapp_connections: {
        Row: {
          branch_id: string | null
          created_at: string
          credentials_ref: string | null
          id: string
          is_active: boolean
          last_error: string | null
          mode: string
          phone: string
          provider: string | null
          status: string
          tenant_id: string
          updated_at: string
          verified_at: string | null
        }
        ComputedFields: never
        Insert: {
          branch_id?: string | null
          created_at?: string
          credentials_ref?: string | null
          id?: string
          is_active?: boolean
          last_error?: string | null
          mode?: string
          phone: string
          provider?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          branch_id?: string | null
          created_at?: string
          credentials_ref?: string | null
          id?: string
          is_active?: boolean
          last_error?: string | null
          mode?: string
          phone?: string
          provider?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_connections_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "whatsapp_connections_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      orders_visible: {
        Row: {
          address_snapshot: Json | null
          attended_by: string | null
          branch_id: string | null
          cancelled_at: string | null
          channel: string | null
          completed_at: string | null
          confirmed_at: string | null
          coupon_id: string | null
          created_at: string | null
          customer_id: string | null
          customer_snapshot: Json | null
          delivery_fee_cents: number | null
          discount_cents: number | null
          display_number: number | null
          id: string | null
          local_date: string | null
          modality: string | null
          notes: string | null
          out_for_delivery_at: string | null
          paid_at: string | null
          payment_reference: string | null
          preparing_at: string | null
          promised_at: string | null
          ready_at: string | null
          scheduled_for: string | null
          status: string | null
          subtotal_cents: number | null
          tenant_id: string | null
          total_cents: number | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          address_snapshot?: never
          attended_by?: string | null
          branch_id?: string | null
          cancelled_at?: string | null
          channel?: string | null
          completed_at?: string | null
          confirmed_at?: string | null
          coupon_id?: string | null
          created_at?: string | null
          customer_id?: string | null
          customer_snapshot?: never
          delivery_fee_cents?: number | null
          discount_cents?: number | null
          display_number?: number | null
          id?: string | null
          local_date?: string | null
          modality?: string | null
          notes?: string | null
          out_for_delivery_at?: string | null
          paid_at?: string | null
          payment_reference?: string | null
          preparing_at?: string | null
          promised_at?: string | null
          ready_at?: string | null
          scheduled_for?: string | null
          status?: string | null
          subtotal_cents?: number | null
          tenant_id?: string | null
          total_cents?: number | null
          updated_at?: string | null
        }
        Update: {
          address_snapshot?: never
          attended_by?: string | null
          branch_id?: string | null
          cancelled_at?: string | null
          channel?: string | null
          completed_at?: string | null
          confirmed_at?: string | null
          coupon_id?: string | null
          created_at?: string | null
          customer_id?: string | null
          customer_snapshot?: never
          delivery_fee_cents?: number | null
          discount_cents?: number | null
          display_number?: number | null
          id?: string | null
          local_date?: string | null
          modality?: string | null
          notes?: string | null
          out_for_delivery_at?: string | null
          paid_at?: string | null
          payment_reference?: string | null
          preparing_at?: string | null
          promised_at?: string | null
          ready_at?: string | null
          scheduled_for?: string | null
          status?: string | null
          subtotal_cents?: number | null
          tenant_id?: string | null
          total_cents?: number | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "orders_attended_by_fkey"
            columns: ["attended_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_attended_by_fkey"
            columns: ["attended_by"]
            isOneToOne: false
            referencedRelation: "users_visible"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_tenant_id_branch_id_fkey"
            columns: ["tenant_id", "branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_coupon_id_fkey"
            columns: ["tenant_id", "coupon_id"]
            isOneToOne: false
            referencedRelation: "coupons"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_customer_id_fkey"
            columns: ["tenant_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["tenant_id", "id"]
          },
          {
            foreignKeyName: "orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      users_visible: {
        Row: {
          avatar_path: string | null
          created_at: string | null
          id: string | null
          name: string | null
          phone: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_path?: string | null
          created_at?: string | null
          id?: string | null
          name?: string | null
          phone?: never
          updated_at?: string | null
        }
        Update: {
          avatar_path?: string | null
          created_at?: string | null
          id?: string | null
          name?: string | null
          phone?: never
          updated_at?: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      activate_tenant: { Args: { p_tenant: string }; Returns: undefined }
      add_ledger_adjustment: {
        Args: {
          p_amount_cents: number
          p_branch: string
          p_reason: string
          p_tenant: string
        }
        Returns: string
      }
      add_member: {
        Args: {
          p_branch?: string
          p_role_key: string
          p_tenant: string
          p_user: string
        }
        Returns: string
      }
      add_order_note: {
        Args: { p_body: string; p_order: string; p_tenant: string }
        Returns: string
      }
      admin_open_support_grant: {
        Args: {
          p_hours?: number
          p_reason: string
          p_tenant: string
          p_ticket_ref: string
        }
        Returns: string
      }
      admin_set_plan: {
        Args: {
          p_active?: boolean
          p_description?: string
          p_features: Json
          p_key: string
          p_limits: Json
          p_name: string
          p_price_cents?: number
        }
        Returns: string
      }
      admin_set_subscription: {
        Args: { p_plan_key?: string; p_status: string; p_tenant: string }
        Returns: undefined
      }
      admin_set_tenant_status: {
        Args: { p_reason?: string; p_status: string; p_tenant: string }
        Returns: undefined
      }
      anonymize_customer: {
        Args: { p_customer: string; p_request?: string; p_tenant: string }
        Returns: undefined
      }
      anonymize_unconfirmed_customers: {
        Args: { p_days?: number; p_limit?: number }
        Returns: Json
      }
      assign_driver: {
        Args: { p_delivery: string; p_driver: string; p_tenant: string }
        Returns: Json
      }
      cancel_order: {
        Args: {
          p_order: string
          p_partial_cents?: number
          p_reason_code: string
          p_reason_text?: string
          p_refund_policy?: string
          p_tenant: string
        }
        Returns: Json
      }
      claim_outbound_messages: { Args: { p_limit?: number }; Returns: Json }
      close_cash: {
        Args: { p_branch: string; p_notes?: string; p_tenant: string }
        Returns: Json
      }
      coupon_usage: {
        Args: { p_coupon: string; p_tenant: string }
        Returns: Json
      }
      create_custom_role: {
        Args: {
          p_key: string
          p_name: string
          p_permissions: string[]
          p_tenant: string
        }
        Returns: string
      }
      create_order: { Args: { p_in: Json; p_slug: string }; Returns: Json }
      create_order_staff: {
        Args: { p_channel: string; p_in: Json; p_tenant: string }
        Returns: Json
      }
      create_tenant: {
        Args: { p_branch_name?: string; p_name: string; p_slug: string }
        Returns: string
      }
      customer_cancel_order: {
        Args: { p_public_token: string; p_reason?: string }
        Returns: Json
      }
      dashboard_overview: {
        Args: {
          p_branch?: string
          p_from: string
          p_tenant: string
          p_to: string
        }
        Returns: Json
      }
      delivery_complete: {
        Args: { p_delivery: string; p_tenant: string }
        Returns: Json
      }
      delivery_depart: {
        Args: { p_delivery: string; p_tenant: string }
        Returns: Json
      }
      disable_whatsapp_connection: {
        Args: { p_connection: string; p_tenant: string }
        Returns: undefined
      }
      dismiss_message: {
        Args: { p_message: string; p_tenant: string }
        Returns: undefined
      }
      driver_document: {
        Args: { p_driver: string; p_tenant: string }
        Returns: string
      }
      expire_unconfirmed_orders: { Args: { p_limit?: number }; Returns: Json }
      export_customer_data: {
        Args: { p_customer: string; p_request?: string; p_tenant: string }
        Returns: Json
      }
      finance_backfill: { Args: { p_tenant: string }; Returns: number }
      finance_reconciliation: { Args: { p_tenant: string }; Returns: Json }
      finance_summary: {
        Args: {
          p_branch?: string
          p_from: string
          p_tenant: string
          p_to: string
        }
        Returns: Json
      }
      flag_order_delay: {
        Args: { p_note?: string; p_order: string; p_tenant: string }
        Returns: undefined
      }
      grant_support_access: {
        Args: {
          p_admin_user: string
          p_hours?: number
          p_reason: string
          p_tenant: string
        }
        Returns: string
      }
      kitchen_prep_stats: {
        Args: {
          p_branch?: string
          p_from: string
          p_tenant: string
          p_to: string
        }
        Returns: Json
      }
      kitchen_queue: {
        Args: { p_branch?: string; p_tenant: string }
        Returns: Json
      }
      list_message_templates: { Args: { p_tenant: string }; Returns: Json }
      mark_message_sent: {
        Args: { p_message: string; p_tenant: string }
        Returns: undefined
      }
      mark_notifications_read: {
        Args: { p_ids: string[]; p_tenant: string }
        Returns: number
      }
      my_access: { Args: Record<PropertyKey, never>; Returns: Json }
      my_deliveries: { Args: { p_tenant: string }; Returns: Json }
      my_notifications: {
        Args: { p_limit?: number; p_only_open?: boolean; p_tenant: string }
        Returns: Json
      }
      my_open_request: {
        Args: { p_note?: string; p_public_token: string; p_type: string }
        Returns: Json
      }
      my_privacy: { Args: { p_public_token: string }; Returns: Json }
      my_set_consent: {
        Args: { p_granted: boolean; p_public_token: string; p_purpose: string }
        Returns: Json
      }
      open_cash: { Args: { p_branch: string; p_tenant: string }; Returns: Json }
      open_data_request: {
        Args: {
          p_customer: string
          p_note?: string
          p_tenant: string
          p_type: string
        }
        Returns: string
      }
      order_alerts: {
        Args: { p_branch?: string; p_tenant: string }
        Returns: Json
      }
      order_customer_link: {
        Args: { p_order: string; p_tenant: string }
        Returns: Json
      }
      pending_messages: {
        Args: { p_branch?: string; p_tenant: string }
        Returns: Json
      }
      platform_health: { Args: Record<PropertyKey, never>; Returns: Json }
      platform_overview: {
        Args: { p_from: string; p_to: string }
        Returns: Json
      }
      preview_message_template: {
        Args: { p_body: string; p_tenant: string }
        Returns: string
      }
      privacy_notice: { Args: { p_slug: string }; Returns: Json }
      recipe_cost: {
        Args: {
          p_branch?: string
          p_options?: string[]
          p_product: string
          p_tenant: string
        }
        Returns: Json
      }
      record_consent: {
        Args: {
          p_customer: string
          p_purpose: string
          p_source?: string
          p_tenant: string
        }
        Returns: string
      }
      record_stock_movement: {
        Args: {
          p_branch: string
          p_item: string
          p_kind: string
          p_quantity: number
          p_reason?: string
          p_tenant: string
          p_unit_cost_cents?: number
        }
        Returns: number
      }
      register_payment: {
        Args: {
          p_method?: string
          p_note?: string
          p_order: string
          p_tenant: string
        }
        Returns: Json
      }
      register_refund: {
        Args: {
          p_amount_cents: number
          p_key?: string
          p_payment: string
          p_reason: string
          p_tenant: string
        }
        Returns: string
      }
      report_delivery_problem: {
        Args: {
          p_delivery: string
          p_description: string
          p_tenant: string
          p_type: string
        }
        Returns: Json
      }
      report_message_result: {
        Args: {
          p_error?: string
          p_message: string
          p_ok: boolean
          p_provider_message_id?: string
        }
        Returns: string
      }
      report_whatsapp_verification: {
        Args: { p_connection: string; p_error?: string; p_ok: boolean }
        Returns: undefined
      }
      reset_message_template: {
        Args: { p_event: string; p_tenant: string }
        Returns: undefined
      }
      resolve_delivery_problem: {
        Args: {
          p_delivery: string
          p_note?: string
          p_partial_cents?: number
          p_refund_policy?: string
          p_resolution: string
          p_tenant: string
        }
        Returns: Json
      }
      revoke_consent: {
        Args: { p_customer: string; p_purpose: string; p_tenant: string }
        Returns: boolean
      }
      revoke_support_access: { Args: { p_grant: string }; Returns: undefined }
      run_retention: { Args: { p_limit?: number }; Returns: Json }
      sales_report: {
        Args: {
          p_branch?: string
          p_from: string
          p_tenant: string
          p_to: string
        }
        Returns: Json
      }
      set_delivery_fee: {
        Args: {
          p_fee_cents: number
          p_free_above_cents?: number
          p_min_order_cents?: number
          p_tenant: string
          p_zone: string
        }
        Returns: string
      }
      set_member_status: {
        Args: { p_status: string; p_tenant: string; p_user: string }
        Returns: undefined
      }
      set_message_template: {
        Args: {
          p_active?: boolean
          p_body?: string
          p_event: string
          p_tenant: string
        }
        Returns: string
      }
      set_product_price: {
        Args: {
          p_branch: string
          p_price_cents: number
          p_product: string
          p_tenant: string
        }
        Returns: string
      }
      set_stock_count: {
        Args: {
          p_branch: string
          p_counted: number
          p_item: string
          p_reason?: string
          p_tenant: string
        }
        Returns: number
      }
      set_whatsapp_connection: {
        Args: {
          p_branch: string
          p_credentials_ref?: string
          p_mode: string
          p_phone: string
          p_provider?: string
          p_tenant: string
        }
        Returns: string
      }
      stock_overview: {
        Args: { p_branch: string; p_tenant: string }
        Returns: Json
      }
      store_delivery_quote: {
        Args: {
          p_branch: string
          p_district: string
          p_slug: string
          p_subtotal_cents: number
        }
        Returns: Json
      }
      store_info: { Args: { p_slug: string }; Returns: Json }
      store_menu: { Args: { p_branch?: string; p_slug: string }; Returns: Json }
      store_quote: { Args: { p_in: Json; p_slug: string }; Returns: Json }
      store_zones: { Args: { p_branch: string; p_slug: string }; Returns: Json }
      support_log_access: {
        Args: { p_grant: string; p_note?: string; p_resource: string }
        Returns: undefined
      }
      tenant_plan_usage: { Args: { p_tenant: string }; Returns: Json }
      track_order: { Args: { p_public_token: string }; Returns: Json }
      transition_order: {
        Args: {
          p_order: string
          p_reason?: string
          p_tenant: string
          p_to: string
        }
        Returns: Json
      }
      unassign_driver: {
        Args: { p_delivery: string; p_tenant: string }
        Returns: Json
      }
      update_data_request: {
        Args: {
          p_note?: string
          p_request: string
          p_status: string
          p_tenant: string
        }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
