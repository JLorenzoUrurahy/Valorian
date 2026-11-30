(ns frontend.components.user.login
  "Sign-in form for Valorian accounts, served by the Valorian server's /auth."
  (:require [clojure.string :as string]
            [dommy.core :refer-macros [sel]]
            [frontend.config :as config]
            [frontend.context.i18n :refer [t]]
            [frontend.handler.route :as route-handler]
            [frontend.handler.user :as user]
            [frontend.modules.shortcut.core :as shortcut]
            [frontend.rfx :as rfx]
            [frontend.state :as state]
            [io.factorhouse.hsx.core :as hsx]
            [logseq.shui.hooks :as hooks]
            [logseq.shui.ui :as shui]
            [promesa.core :as p]))

(defn- auth-error-message
  [status]
  (case status
    401 (t :account/auth-error-invalid-credentials)
    429 (t :account/auth-error-too-many-attempts)
    (t :account/auth-error-generic)))

(defn- <sign-in!
  [email password]
  (p/let [resp (js/fetch (str (config/auth-base) "/login")
                         #js {:method "POST"
                              :headers #js {"content-type" "application/json"}
                              :body (js/JSON.stringify #js {:email email :password password})})
          body (when (.-ok resp) (.json resp))]
    (if (.-ok resp)
      (js->clj body :keywordize-keys true)
      (throw (ex-info "sign-in failed" {:status (.-status resp)})))))

(defn- on-signed-in!
  [tokens]
  (user/login-with-tokens! tokens)
  (shui/dialog-close!)
  (shui/popup-hide!)
  (when (= :user-login (state/get-current-route))
    (route-handler/redirect! {:to :home})))

(defn- input-row
  [{:keys [id label error] :as props}]
  [:div.relative.w-full.flex.flex-col.gap-3.pb-1
   [:label.text-sm.font-medium {:for id} label]
   [shui/input (dissoc props :label :error)]
   (when error
     [shui/alert {:variant :destructive}
      [shui/alert-description error]])])

(defn- submit-button
  [loading? label]
  [shui/button {:type "submit" :disabled loading? :class "w-full"} label])

(hsx/defc login-form
  []
  (let [[loading? set-loading!] (hooks/use-state false)
        [error set-error!] (hooks/use-state nil)
        email-ref (hooks/use-ref nil)]
    (hooks/use-effect!
     (fn []
       (let [timeout (js/setTimeout #(some-> (hooks/deref email-ref) (.focus)) 16)]
         #(js/clearTimeout timeout)))
     [])
    [:form.relative.flex.flex-col.justify-center.items-center.gap-4.w-full
     {:on-submit
      (fn [^js event]
        (.preventDefault event)
        (set-error! nil)
        (let [data (js/FormData. (.-target event))
              email (string/trim (or (.get data "email") ""))
              password (.get data "password")]
          (set-loading! true)
          (-> (<sign-in! email password)
              (p/then on-signed-in!)
              (p/catch #(set-error! (auth-error-message (:status (ex-data %)))))
              (p/finally #(set-loading! false)))))}
     (when error
       [shui/alert {:variant :destructive :class "w-full"}
        [shui/alert-description error]])
     (input-row {:id "email" :type "email" :name "email" :required true :auto-focus true
                 :ref email-ref
                 :auto-complete "username" :label (t :account/email)})
     (input-row {:id "password" :type "password" :name "password" :required true
                 :auto-complete "current-password" :label (t :account/password)})
     [:div.w-full
      (submit-button loading? (t :account/sign-in))]]))

(hsx/defc authenticator
  [{:keys [title-render]}]
  (let [refresh-token (rfx/use-sub [:auth/refresh-token])
        logged-in? (not (string/blank? (or refresh-token "")))]
    [:<>
     (when title-render (title-render "login" (t :ui/login)))
     [:div.ls-authenticator-content
      (if (and logged-in? (user/user-uuid))
        [:div.w-full.text-center
         [:p.mb-4 (t :account/already-logged-in-as (or (user/email) (user/username)))]
         [shui/button {:variant :secondary :class "w-full"
                       :on-click #(user/logout)}
          (t :account/sign-out)]]
        (login-form))]]))

(hsx/defc page-impl
  []
  [:div.cp__user-login
   (authenticator
    {:title-render (fn [key title]
                     (shui/card-header
                      {:class "px-0"
                       :data-auth-title-key (str key)}
                      (shui/card-title {:class "capitalize"} title)))})])

(hsx/defc dialog-inner
  []
  (shortcut/use-disable-all-shortcuts!)
  (page-impl))

(hsx/defc page
  []
  [:div.pt-10 (page-impl)])

(defn open-login-modal!
  []
  (shui/dialog-open!
   (fn [_close] (dialog-inner))
   {:label :user-login
    :content-props {:onPointerDownOutside #(if (seq (sel "[data-auth-title-key='login']"))
                                             (let [inputs (sel ".ls-authenticator-content form input:not([type=checkbox])")
                                                   inputs (some->> inputs (map (fn [^js e] (.-value e))) (remove string/blank?))]
                                               (when (seq inputs)
                                                 (.preventDefault %)))
                                             (.preventDefault %))}}))
